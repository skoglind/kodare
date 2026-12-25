#!/usr/bin/env bash
# The AppImage tools of the Tauri bundler at pinned versions, checked by SHA-256:
#
#   build/appimage-tools.sh fetch              puts them where the bundler looks; prints the AppImage runtime's path
#   build/appimage-tools.sh check <AppImage>   after the build: nothing else was fetched, the AppImage has our runtime
#   build/appimage-tools.sh update-info <AppImage>   prints the update information embedded in it
#   build/appimage-tools.sh zsync <AppImage>   writes <AppImage>.zsync, with the pinned plugin's own zsyncmake
#
# The bundler downloads whatever is missing in its tool directory, ${XDG_CACHE_HOME:-~/.cache}/tauri, and the AppImage
# plugin downloads the runtime on every build unless LDAI_RUNTIME_FILE names one. So `fetch` places them all there,
# checked. `check` fails when the tool directory holds any other file (a CLI update that wants another linuxdeploy: update
# the table), when a pinned file changed, or when the AppImage does not begin with the pinned runtime, except its
# .digest_md5 (16 bytes) and .upd_info (1024 bytes) sections, which appimagetool fills in.
#
# The .zsync that appimagetool writes itself names the bundler's file, not the release asset: hence `zsync`.
#
# Some tools are `continuous` builds that upstream replaces. `mirror:<asset id>` below is the reviewed copy, an asset of
# the private repository BUILD_TOOLS_REPOSITORY (owner/name; default: the checkout's own GitHub repository), read with
# BUILD_TOOLS_TOKEN (default: `gh auth token`). To move a pin: download the new file, look at what changed upstream, add
# it to a new build-tools release, put its asset id and SHA-256 here, and prove the build with a test-* tag.
#
# A machine without the token: `KODARE_APPIMAGE_ARCH=<its arch> XDG_CACHE_HOME=<dir> build/appimage-tools.sh fetch` on
# another one, then copy <dir>/tauri to its ~/.cache/tauri. `fetch` there checks the files as any download.
set -euo pipefail

arch=${KODARE_APPIMAGE_ARCH:-$(uname -m)}
dir="${XDG_CACHE_HOME:-$HOME/.cache}/tauri"
# The bundler writes this itself, from the CLI binary.
generated=("gstreamer-1.0/$arch/libgsttauriasset.so")
plugin="linuxdeploy-plugin-appimage-$arch/linuxdeploy-plugin-appimage.AppImage"
runtime="kodare-appimage-runtime-$arch"

# <file in the tool directory>|<arch>|<URL>|<SHA-256>
pins='
AppRun-x86_64|x86_64|https://github.com/tauri-apps/binary-releases/releases/download/apprun-old/AppRun-x86_64|f30140a43a0a59e46db21bdefdf749b9e9f2c6946e92afabbacf98b8ae73fb4f
linuxdeploy-07333c6-x86_64/linuxdeploy-07333c6-x86_64.AppImage|x86_64|https://github.com/tauri-apps/binary-releases/releases/download/linuxdeploy-07333c6/linuxdeploy-x86_64.AppImage|36a2d7e274d12e1050d0e9ecfe11d339ed54720b2bec464c286d53f8b07f5c62
linuxdeploy-plugin-appimage-x86_64/linuxdeploy-plugin-appimage.AppImage|x86_64|mirror:818193771|49d6a17160675a6bd1781699aae6bdf7692d98552e02a3671d2183d10547842e
kodare-appimage-runtime-x86_64|x86_64|mirror:818193791|617aa77314d57c8b8e4fae9c3f0b35af7b30d5529cb69e98f64f92510ed98a46
AppRun-aarch64|aarch64|https://github.com/tauri-apps/binary-releases/releases/download/apprun-old/AppRun-aarch64|072f17c0895a85c490282fe5395c5007e5fc75da727e553b3b8fb680feb11578
linuxdeploy-07333c6-aarch64/linuxdeploy-07333c6-aarch64.AppImage|aarch64|https://github.com/tauri-apps/binary-releases/releases/download/linuxdeploy-07333c6/linuxdeploy-aarch64.AppImage|556ab80baa98e600aa80f0dcedfb70bca0e1ce7e9f147fb345be3fcc3e91b2b1
linuxdeploy-plugin-appimage-aarch64/linuxdeploy-plugin-appimage.AppImage|aarch64|mirror:821117734|158b3310cc30fbebd934accc0d14a4975125882ad45a52623b7d8bccb0be7d7d
kodare-appimage-runtime-aarch64|aarch64|mirror:818193778|9a72a744d221576c9347ec074243acc5c3c7568896b12714e0e82e9f0bf47900
'
mapfile -t mine < <(grep "^[^|]*|$arch|" <<<"$pins")
[ ${#mine[@]} -gt 0 ] || { echo "no pinned AppImage tools for $arch" >&2; exit 1; }

sha() { sha256sum "$1" | cut -d' ' -f1; }

# owner/name of the checkout's `origin` remote on GitHub, or nothing.
origin_repo() {
  git -C "$(dirname "$0")" remote get-url origin 2>/dev/null |
    sed -nE 's#^(git@github\.com:|https://github\.com/|ssh://git@github\.com/)([^/]+/[^/]+)$#\2#p' | sed 's/\.git$//'
}

# A `mirror:<asset id>` through the GitHub API with the build-tools token, else the URL.
download() { # <url> <file>
  local url=$1 out=$2 token
  if [[ "$url" == mirror:* ]]; then
    local repo
    token=${BUILD_TOOLS_TOKEN:-$(gh auth token 2>/dev/null || true)}
    repo=${BUILD_TOOLS_REPOSITORY:-$(gh repo view --json nameWithOwner --jq .nameWithOwner 2>/dev/null || true)}
    [ -n "$repo" ] || repo=$(origin_repo)
    [ -n "$token" ] && [ -n "$repo" ] || {
      echo "${url#mirror:}: a build-tools asset needs BUILD_TOOLS_REPOSITORY and BUILD_TOOLS_TOKEN (or a gh login in" \
        "the repository that holds them); see build/appimage-tools.sh" >&2
      exit 1
    }
    curl --proto '=https' --tlsv1.2 -fsSL --retry 3 -o "$out" \
      -H "Authorization: Bearer $token" -H "Accept: application/octet-stream" \
      "https://api.github.com/repos/$repo/releases/assets/${url#mirror:}"
  else
    curl --proto '=https' --tlsv1.2 -fsSL --retry 3 -o "$out" "$url"
  fi
}

fetch() {
  local line file url want tmp old
  mkdir -p "$dir"
  # The flat layout of CLI 2.12: the AppImage plugin moves (its download needs a token); `check`
  # would refuse the rest.
  old="$dir/linuxdeploy-plugin-appimage.AppImage"
  if [ -f "$old" ]; then
    mkdir -p "$dir/$(dirname "$plugin")"
    mv -n "$old" "$dir/$plugin"
    rm -f "$old"
  fi
  rm -f "$dir"/linuxdeploy-*-"$arch".AppImage "$dir"/linuxdeploy-plugin-{gtk,gstreamer}.sh
  tmp=$(mktemp -d)
  for line in "${mine[@]}"; do
    IFS='|' read -r file _ url want <<<"$line"
    if [ -f "$dir/$file" ] && [ "$(sha "$dir/$file")" = "$want" ]; then
      echo "  $file: pinned, present" >&2
      continue
    fi
    download "$url" "$tmp/tool"
    [ "$(sha "$tmp/tool")" = "$want" ] || { echo "$url: SHA-256 $(sha "$tmp/tool"), expected $want" >&2; exit 1; }
    install -D -m 755 "$tmp/tool" "$dir/$file"
    echo "  $file: fetched and checked" >&2
  done
  rm -rf "$tmp"
  echo "$dir/$runtime"
}

# Prints "<offset> <size>" (decimal) of a section of an ELF file (the runtime, an AppImage).
section() { # <file> <.digest_md5 | .upd_info>
  local hex
  case "$2" in .digest_md5 | .upd_info) ;; *) echo "unknown section $2" >&2; exit 2 ;; esac
  hex=$(readelf -SW "$1" | sed -nE "s/.*\\$2 +PROGBITS +[0-9a-f]+ +([0-9a-f]+) +([0-9a-f]+) .*/\1 \2/p")
  [ -n "$hex" ] || { echo "$1: no $2 section" >&2; exit 1; }
  echo "$((16#${hex% *})) $((16#${hex#* }))"
}

check() {
  local appimage=${1:?check needs the AppImage}
  local line file want f known ok=1 tmp n off size name
  for line in "${mine[@]}"; do
    IFS='|' read -r file _ _ want <<<"$line"
    [ "$(sha "$dir/$file")" = "$want" ] || { echo "$dir/$file changed during the build" >&2; ok=0; }
  done
  while IFS= read -r f; do
    known=0
    for line in "${mine[@]}"; do [ "$f" = "${line%%|*}" ] && known=1; done
    for file in "${generated[@]}"; do [ "$f" = "$file" ] && known=1; done
    [ "$known" = 1 ] || { echo "$dir/$f: not pinned (fetched by the bundler?); see build/appimage-tools.sh" >&2; ok=0; }
  done < <(find "$dir" ! -type d -printf '%P\n')
  # The runtime at the start of the AppImage, with what appimagetool writes into it blanked.
  tmp=$(mktemp -d)
  n=$(stat -c %s "$dir/$runtime")
  head -c "$n" "$appimage" >"$tmp/head"
  cp "$dir/$runtime" "$tmp/runtime"
  for name in .digest_md5 .upd_info; do
    read -r off size < <(section "$dir/$runtime" "$name")
    dd if=/dev/zero of="$tmp/head" bs=1 seek="$off" count="$size" conv=notrunc 2>/dev/null
    dd if=/dev/zero of="$tmp/runtime" bs=1 seek="$off" count="$size" conv=notrunc 2>/dev/null
  done
  cmp -s "$tmp/head" "$tmp/runtime" || { echo "$appimage does not carry the pinned runtime $runtime" >&2; ok=0; }
  rm -rf "$tmp"
  [ "$ok" = 1 ] || exit 1
  echo "  $(basename "$appimage"): pinned AppImage tools and runtime only"
}

# An empty line when it has none.
update_info() {
  local appimage=${1:?update-info needs the AppImage} off size
  read -r off size < <(section "$appimage" .upd_info)
  dd if="$appimage" iflag=skip_bytes,count_bytes skip="$off" count="$size" status=none | tr -d '\0'
  echo
}

# The URL in it is relative: the file beside the .zsync.
zsync() {
  local appimage=${1:?zsync needs the AppImage} tool="$dir/$plugin" line want="" tmp zm
  for line in "${mine[@]}"; do [ "${line%%|*}" = "$plugin" ] && want=${line##*|}; done
  [ -f "$tool" ] && [ "$(sha "$tool")" = "$want" ] ||
    { echo "$tool: missing or not the pinned file (build/appimage-tools.sh fetch)" >&2; exit 1; }
  tmp=$(mktemp -d)
  zm="$tmp/squashfs-root/appimagetool-prefix/usr/bin/zsyncmake"
  (cd "$tmp" && "$tool" --appimage-extract appimagetool-prefix/usr/bin/zsyncmake >/dev/null)
  [ -x "$zm" ] || { rm -rf "$tmp"; echo "$tool has no zsyncmake" >&2; exit 1; }
  (cd "$(dirname "$appimage")" &&
    "$zm" -u "$(basename "$appimage")" -o "$(basename "$appimage").zsync" "$(basename "$appimage")") ||
    { rm -rf "$tmp"; echo "zsyncmake failed" >&2; exit 1; }
  rm -rf "$tmp"
  echo "  $(basename "$appimage").zsync"
}

cmd=${1:-}
[ $# -gt 0 ] && shift
case "$cmd" in
  fetch) [ $# -eq 0 ] || { echo "usage: build/appimage-tools.sh fetch" >&2; exit 2; }; fetch ;;
  check) [ $# -eq 1 ] || { echo "usage: build/appimage-tools.sh check <AppImage>" >&2; exit 2; }; check "$1" ;;
  update-info)
    [ $# -eq 1 ] || { echo "usage: build/appimage-tools.sh update-info <AppImage>" >&2; exit 2; }
    update_info "$1"
    ;;
  zsync) [ $# -eq 1 ] || { echo "usage: build/appimage-tools.sh zsync <AppImage>" >&2; exit 2; }; zsync "$1" ;;
  *) sed -n '4,7p' "$0" | sed 's/^# *//' >&2; exit 2 ;;
esac
