#!/usr/bin/env bash
# The AppImage tools of the Tauri bundler at pinned versions, checked by SHA-256 (T-INV-26, SEC-08):
#
#   build/appimage-tools.sh fetch              puts them where the bundler looks; prints the AppImage runtime's path
#   build/appimage-tools.sh check <AppImage>   after the build: nothing else was fetched, the AppImage has our runtime
#   build/appimage-tools.sh update-info <AppImage>   prints the update information embedded in it
#   build/appimage-tools.sh zsync <AppImage>   writes <AppImage>.zsync, with the pinned plugin's own zsyncmake
#
# The bundler (@tauri-apps/cli 2.12.6) downloads into its tool directory, ${XDG_CACHE_HOME:-~/.cache}/tauri, whatever
# is missing there: AppRun-<arch> and linuxdeploy-<revision>-<arch>.AppImage (tauri-apps/binary-releases; it zeroes
# the AppImage magic bytes 8-10 of linuxdeploy after the download) and linuxdeploy-plugin-appimage.AppImage (the
# plugin's `continuous` build); linuxdeploy-plugin-gtk.sh and linuxdeploy-plugin-gstreamer.sh it writes from copies
# inside the CLI. The plugin's appimagetool then downloads the AppImage runtime (AppImage/type2-runtime,
# `continuous`) on every build unless LDAI_RUNTIME_FILE names one. So `fetch` places the first three, checked, where
# the bundler finds them (it does not download a file that is there) and the runtime beside them; build/release.sh
# passes the runtime in LDAI_RUNTIME_FILE and runs `check` on the result. `check` fails when the tool directory holds
# any other file (a CLI update that wants another linuxdeploy revision: update the table) or a pinned file changed,
# and when the AppImage does not begin with the pinned runtime (except the 16 bytes of its .digest_md5 section, which
# appimagetool fills in, and the 1024 bytes of its .upd_info section, which hold the update information). The pins are
# the files the v26.4.373 release was built with (2026-11-28).
#
# A machine without the token or a gh login (TASK-000120) builds AppImages once its tool directory is seeded: on a
# machine that has one, `KODARE_APPIMAGE_ARCH=aarch64 XDG_CACHE_HOME=<dir> build/appimage-tools.sh fetch` fetches the
# other architecture's files into <dir>/tauri; copy them to ~/.cache/tauri on the other machine. `fetch` there finds
# them present and checks their SHA-256, as for any download.
#
# Update information (T-PUB-10, D-192): build/release.sh passes it in LDAI_UPDATE_INFORMATION, and the plugin's
# appimagetool writes it into the runtime's .upd_info section (`update-info` reads it back). appimagetool also writes a
# .zsync beside the bundler's AppImage, but that one names the bundler's file (Kodare_<v>_<arch>.AppImage), not the
# release asset, so `zsync` writes the release's own with the zsyncmake inside the pinned plugin (extracted from it after
# its SHA-256 is checked): no other tool and no download.
#
# Two of the tools are `continuous` builds upstream, which it replaces now and then (linuxdeploy-plugin-appimage was
# rebuilt on 2026-12-01 and stopped matching). Their reviewed files are kept in our own release instead
# (DEC-000045, DEC-000046): `mirror:<asset id>` below is an asset of the private repository BUILD_TOOLS_REPOSITORY
# (owner/name; its release build-tools-2026-11-28), fetched through the GitHub API with BUILD_TOOLS_TOKEN (a read-only
# token). The release workflow passes both from secrets; locally the repository defaults to the checkout's own GitHub
# repository (`gh`, else the `origin` remote's URL) and the token to `gh auth token`. The SHA-256 is checked as for any download, and a
# build never falls back to an unchecked file. To move a pin: download the new file, look at what changed upstream, add
# it to a new build-tools release, put its asset id and SHA-256 here (for linuxdeploy also the hash after the bundler's
# patch: `dd if=/dev/zero of=<file> bs=1 count=3 seek=8 conv=notrunc`), and prove the build with a test-* tag.
set -euo pipefail

arch=${KODARE_APPIMAGE_ARCH:-$(uname -m)}
dir="${XDG_CACHE_HOME:-$HOME/.cache}/tauri"
# The bundler writes these itself, from the CLI binary (no download).
generated=(linuxdeploy-plugin-gtk.sh linuxdeploy-plugin-gstreamer.sh)
runtime="kodare-appimage-runtime-$arch"

# <file in the tool directory>|<arch>|<URL>|<SHA-256 of the download>|<SHA-256 as the bundler keeps it>
pins='
AppRun-x86_64|x86_64|https://github.com/tauri-apps/binary-releases/releases/download/apprun-old/AppRun-x86_64|f30140a43a0a59e46db21bdefdf749b9e9f2c6946e92afabbacf98b8ae73fb4f|f30140a43a0a59e46db21bdefdf749b9e9f2c6946e92afabbacf98b8ae73fb4f
linuxdeploy-07333c6-x86_64.AppImage|x86_64|https://github.com/tauri-apps/binary-releases/releases/download/linuxdeploy-07333c6/linuxdeploy-x86_64.AppImage|36a2d7e274d12e1050d0e9ecfe11d339ed54720b2bec464c286d53f8b07f5c62|bd9521cd5ff3ca351fecb78cd9b236a4e37b3621014ac05cac0c2d767ffa0474
linuxdeploy-plugin-appimage.AppImage|x86_64|mirror:818193771|49d6a17160675a6bd1781699aae6bdf7692d98552e02a3671d2183d10547842e|49d6a17160675a6bd1781699aae6bdf7692d98552e02a3671d2183d10547842e
kodare-appimage-runtime-x86_64|x86_64|mirror:818193791|617aa77314d57c8b8e4fae9c3f0b35af7b30d5529cb69e98f64f92510ed98a46|617aa77314d57c8b8e4fae9c3f0b35af7b30d5529cb69e98f64f92510ed98a46
AppRun-aarch64|aarch64|https://github.com/tauri-apps/binary-releases/releases/download/apprun-old/AppRun-aarch64|072f17c0895a85c490282fe5395c5007e5fc75da727e553b3b8fb680feb11578|072f17c0895a85c490282fe5395c5007e5fc75da727e553b3b8fb680feb11578
linuxdeploy-07333c6-aarch64.AppImage|aarch64|https://github.com/tauri-apps/binary-releases/releases/download/linuxdeploy-07333c6/linuxdeploy-aarch64.AppImage|556ab80baa98e600aa80f0dcedfb70bca0e1ce7e9f147fb345be3fcc3e91b2b1|c42ddaece32fccb249d653f6cffa7cd05a0e38f8c257aff62a8ea2dcf681915f
linuxdeploy-plugin-appimage.AppImage|aarch64|mirror:821117734|158b3310cc30fbebd934accc0d14a4975125882ad45a52623b7d8bccb0be7d7d|158b3310cc30fbebd934accc0d14a4975125882ad45a52623b7d8bccb0be7d7d
kodare-appimage-runtime-aarch64|aarch64|mirror:818193778|9a72a744d221576c9347ec074243acc5c3c7568896b12714e0e82e9f0bf47900|9a72a744d221576c9347ec074243acc5c3c7568896b12714e0e82e9f0bf47900
'
mapfile -t mine < <(grep "^[^|]*|$arch|" <<<"$pins")
[ ${#mine[@]} -gt 0 ] || { echo "no pinned AppImage tools for $arch" >&2; exit 1; }

sha() { sha256sum "$1" | cut -d' ' -f1; }

# owner/name of the checkout's `origin` remote on GitHub (git@github.com:o/n.git, https://github.com/o/n), or nothing.
origin_repo() {
  git -C "$(dirname "$0")" remote get-url origin 2>/dev/null |
    sed -nE 's#^(git@github\.com:|https://github\.com/|ssh://git@github\.com/)([^/]+/[^/]+)$#\2#p' | sed 's/\.git$//'
}

# Downloads <url> to <file>: a `mirror:<asset id>` through the GitHub API with the build-tools token, else the URL.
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
  local line file url want kept tmp
  mkdir -p "$dir"
  tmp=$(mktemp -d)
  for line in "${mine[@]}"; do
    IFS='|' read -r file _ url want kept <<<"$line"
    if [ -f "$dir/$file" ] && [ "$(sha "$dir/$file")" = "$kept" ]; then
      echo "  $file: pinned, present" >&2
      continue
    fi
    download "$url" "$tmp/$file"
    [ "$(sha "$tmp/$file")" = "$want" ] || { echo "$url: SHA-256 $(sha "$tmp/$file"), expected $want" >&2; exit 1; }
    # The bundler's own patch of linuxdeploy (see the top), so it finds the file as it would have left it.
    [ "$kept" = "$want" ] || dd if=/dev/zero of="$tmp/$file" bs=1 count=3 seek=8 conv=notrunc 2>/dev/null
    [ "$(sha "$tmp/$file")" = "$kept" ] || { echo "$file: SHA-256 after the patch is not $kept" >&2; exit 1; }
    install -m 755 "$tmp/$file" "$dir/$file"
    echo "  $file: fetched and checked" >&2
  done
  rm -rf "$tmp"
  echo "$dir/$runtime"
}

# Prints "<offset> <size>" (decimal) of a section (.digest_md5, .upd_info) of an ELF file (the runtime, an AppImage).
section() { # <file> <.digest_md5 | .upd_info>
  local hex
  case "$2" in .digest_md5 | .upd_info) ;; *) echo "unknown section $2" >&2; exit 2 ;; esac
  hex=$(readelf -SW "$1" | sed -nE "s/.*\\$2 +PROGBITS +[0-9a-f]+ +([0-9a-f]+) +([0-9a-f]+) .*/\1 \2/p")
  [ -n "$hex" ] || { echo "$1: no $2 section" >&2; exit 1; }
  echo "$((16#${hex% *})) $((16#${hex#* }))"
}

check() {
  local appimage=${1:?check needs the AppImage}
  local line file kept f known ok=1 tmp n off size name
  for line in "${mine[@]}"; do
    IFS='|' read -r file _ _ _ kept <<<"$line"
    [ "$(sha "$dir/$file")" = "$kept" ] || { echo "$dir/$file changed during the build" >&2; ok=0; }
  done
  for f in "$dir"/*; do
    known=0
    for line in "${mine[@]}"; do [ "$(basename "$f")" = "${line%%|*}" ] && known=1; done
    for file in "${generated[@]}"; do [ "$(basename "$f")" = "$file" ] && known=1; done
    [ "$known" = 1 ] || { echo "$f: not pinned (fetched by the bundler?); see build/appimage-tools.sh" >&2; ok=0; }
  done
  # The runtime at the start of the AppImage, with the digest and the update information that appimagetool writes into
  # it blanked.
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

# The update information in an AppImage's .upd_info section (an empty line when it has none).
update_info() {
  local appimage=${1:?update-info needs the AppImage} off size
  read -r off size < <(section "$appimage" .upd_info)
  dd if="$appimage" iflag=skip_bytes,count_bytes skip="$off" count="$size" status=none | tr -d '\0'
  echo
}

# <AppImage>.zsync for the AppImage under its own name: the URL in it is relative, the file beside the .zsync.
zsync() {
  local appimage=${1:?zsync needs the AppImage} plugin="$dir/linuxdeploy-plugin-appimage.AppImage" line kept="" tmp zm
  for line in "${mine[@]}"; do [ "${line%%|*}" = linuxdeploy-plugin-appimage.AppImage ] && kept=${line##*|}; done
  [ -f "$plugin" ] && [ "$(sha "$plugin")" = "$kept" ] ||
    { echo "$plugin: missing or not the pinned file (build/appimage-tools.sh fetch)" >&2; exit 1; }
  tmp=$(mktemp -d)
  zm="$tmp/squashfs-root/appimagetool-prefix/usr/bin/zsyncmake"
  (cd "$tmp" && "$plugin" --appimage-extract appimagetool-prefix/usr/bin/zsyncmake >/dev/null)
  [ -x "$zm" ] || { rm -rf "$tmp"; echo "$plugin has no zsyncmake" >&2; exit 1; }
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
