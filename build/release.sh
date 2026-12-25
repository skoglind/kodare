#!/usr/bin/env bash
# Builds the release packages of Kodare for the host architecture and collects them with SHA256SUMS:
#
#   build/release.sh [--skip-build] [--bundles rpm,deb,appimage] [--out <dir>] [--sign <key>]
#
# The version <v> is YY.Q.BBBB in its semver form, 26.4.307, from build/version.sh (it needs the full history, not a
# shallow clone). It is passed to the build as the Tauri config's version (the committed manifests keep a placeholder)
# and in KODARE_VERSION; the packages are <v>-1 (RPM) and <v> (deb). Nothing is committed. A release tag is v<v>.
#
# Each package is written under two names: a versioned one and a stable, version-less one that download links can use
# (https://github.com/skoglind/kodare/releases/latest/download/<stable name>):
#
#   x86_64:   kodare-<v>-1.x86_64.rpm    kodare_<v>_amd64.deb    kodare_<v>_x86_64.AppImage
#             kodare-x86_64.rpm          kodare-amd64.deb        kodare-x86_64.AppImage
#   aarch64:  kodare-<v>-1.aarch64.rpm   kodare_<v>_arm64.deb    kodare_<v>_aarch64.AppImage
#             kodare-aarch64.rpm         kodare-arm64.deb        kodare-aarch64.AppImage
#
# Beside the stable AppImage: kodare-<arch>.AppImage.zsync. The AppImage's update information names it in the latest
# GitHub release, so AppImageUpdate fetches only the changed blocks.
#
# Tauri's own names stay in <target>/release/bundle/. The AppImage tools are fetched first at pinned versions and checked
# afterwards (build/appimage-tools.sh), so nothing unpinned is downloaded. Building a .deb needs no dpkg.
# The full release profile (Cargo.toml: fat LTO, one codegen unit) is used; CARGO_TARGET_DIR and CARGO_BUILD_JOBS are
# honoured. Default output: <target>/release-assets.
#
# Every package carries the AppStream MetaInfo (build/metainfo.ts), checked with appstreamcli when that is installed.
#
# The RPM and the .deb install the desktop entry as app.kodare.Kodare.desktop, the windows' app id: KWin finds the title
# bar's icon by that file name. The bundler names it after productName, with no setting for it, so kodare-repack renames
# it in both packages. The AppImage keeps Kodare.desktop, and carries a MetaInfo of its own whose launchable names it.
#
# --sign <key> signs the RPM with that GnuPG key (fingerprint or user ID; build/rpm-repo.sh sign). Without it the RPM is
# unsigned; the release workflow signs it in its publish job instead, away from the build's npm/cargo code.
set -euo pipefail

repo="$(cd "$(dirname "$0")/.." && pwd)"
cd "$repo"
. build/common.sh
bundles=rpm,deb,appimage
build=1
target="${CARGO_TARGET_DIR:-$repo/src-tauri/target}"
out=""
sign=""
while [ $# -gt 0 ]; do
  case "$1" in
    --skip-build) build=0 ;;
    --bundles) bundles=${2:?--bundles needs a list}; shift ;;
    --out) out=${2:?--out needs a directory}; shift ;;
    --sign) sign=${2:?--sign needs a key}; shift ;;
    *)
      echo "usage: build/release.sh [--skip-build] [--bundles rpm,deb,appimage] [--out <dir>] [--sign <key>]" >&2
      exit 2
      ;;
  esac
  shift
done
out="${out:-$target/release-assets}"

version=$(build/version.sh)
arch=$(uname -m)
case "$arch" in
  x86_64) debarch=amd64 ;;
  aarch64) debarch=arm64 ;;
  *) echo "unsupported architecture: $arch" >&2; exit 1 ;;
esac

# In /usr/bin of every package (the AppImage's usr/bin). Tauri bundles the statusline hook and the
# terminals' service itself, as bins of the app's package; the helpers are workspace members of their own, built here first
# and added through the bundle's `files`, which take an absolute path.
binaries=(kodare kodare-statusline kodare-service $helpers)
decision="$target/release/kodare-decision"
task="$target/release/kodare-task"
metainfo_path=/usr/share/metainfo/app.kodare.Kodare.metainfo.xml
metainfo="$target/metainfo/app.kodare.Kodare.metainfo.xml"
# The AppImage's own, with Kodare.desktop as the launchable.
metainfo_appimage="$target/metainfo-appimage/app.kodare.Kodare.metainfo.xml"
# The bundler's name, and the one the RPM and the .deb install.
bundler_entry=Kodare.desktop
desktop_entry=app.kodare.Kodare.desktop
update_info="gh-releases-zsync|skoglind|kodare|latest|kodare-$arch.AppImage.zsync"
if [ "$build" = 1 ]; then
  echo "Building Kodare $version ($(build/version.sh display))"
  # The only reader of the build-tools token is the fetch: do it first and drop the token, so no
  # build script, proc macro or npm package of the builds below sees it.
  if [[ ",$bundles," == *,appimage,* ]]; then
    echo "AppImage tools (pinned, build/appimage-tools.sh):"
    LDAI_RUNTIME_FILE=$(build/appimage-tools.sh fetch)
    LDAI_UPDATE_INFORMATION=$update_info
    export LDAI_RUNTIME_FILE LDAI_UPDATE_INFORMATION
  fi
  unset BUILD_TOOLS_TOKEN BUILD_TOOLS_REPOSITORY
  KODARE_VERSION="$version" CARGO_TARGET_DIR="$target" \
    cargo build --release --locked --manifest-path src-tauri/Cargo.toml -p kodare-decision -p kodare-task \
    -p kodare-repack
  # They must start without the GUI stack (also crates/kodare-{decision,task}/tests/no_gui.rs).
  for cli in "$decision" "$task"; do
    if ldd "$cli" | grep -E 'lib(gtk|gdk|webkit2gtk|javascriptcore|soup|dbus)'; then
      echo "$cli links a GUI or D-Bus library" >&2
      exit 1
    fi
  done
  node build/metainfo.ts --version "$version" "$metainfo"
  node build/metainfo.ts --version "$version" --desktop-id "$bundler_entry" "$metainfo_appimage"
  if command -v appstreamcli >/dev/null; then
    appstreamcli validate --no-net "$metainfo"
    appstreamcli validate --no-net "$metainfo_appimage"
  else
    echo "  (no appstreamcli here: the MetaInfo is validated by CI's metainfo job and build/metainfo-check.sh)"
  fi
  extra="{\"/usr/bin/kodare-decision\":\"$decision\",\"/usr/bin/kodare-task\":\"$task\",\"$metainfo_path\":\"$metainfo\"}"
  extra_appimage=${extra/\"$metainfo\"/\"$metainfo_appimage\"}
  KODARE_VERSION="$version" CARGO_TARGET_DIR="$target" npm run tauri build -- --bundles "$bundles" \
    --config "{\"version\":\"$version\",\"bundle\":{\"linux\":{\"rpm\":{\"files\":$extra},\"deb\":{\"files\":$extra},\"appimage\":{\"files\":$extra_appimage}}}}"
  for b in ${bundles//,/ }; do
    case "$b" in
      rpm) pkg="$target/release/bundle/rpm/Kodare-$version-1.$arch.rpm" ;;
      deb) pkg="$target/release/bundle/deb/Kodare_${version}_$debarch.deb" ;;
      *) continue ;;
    esac
    "$target/release/kodare-repack" "$pkg" "/usr/share/applications/$bundler_entry" \
      "/usr/share/applications/$desktop_entry"
  done
fi

no_test_switches "$target/release/kodare"

# Every one of $binaries, the MetaInfo and the desktop entry, with no Kodare.desktop beside it in
# the RPM and the .deb.
check_contents() { # <kind> <package>
  local files tmp pkg entry launchable
  pkg=$(realpath "$2")
  tmp=$(mktemp -d)
  case "$1" in
    rpm) files=$(rpm -qlp "$pkg") ;;
    deb) files=$(cd "$tmp" && ar x "$pkg" && tar -tf data.tar.* | sed -E 's|^(\./)?|/|') ;;
    # Extracting needs no FUSE; it runs the AppImage's own runtime, which this script just built.
    appimage) files=$(cd "$tmp" && "$pkg" --appimage-extract >/dev/null && cd squashfs-root && find . | sed 's|^\./|/|') ;;
  esac
  if [ "$1" = appimage ]; then
    launchable=$(grep -o '<launchable type="desktop-id">[^<]*' "$tmp/squashfs-root$metainfo_path" | sed 's/.*>//')
    if [ "$launchable" != "$bundler_entry" ]; then
      rm -rf "$tmp"
      echo "$2: the MetaInfo's launchable is '$launchable', not $bundler_entry" >&2
      exit 1
    fi
  fi
  rm -rf "$tmp"
  case "$1" in
    appimage) entry=$bundler_entry ;;
    *)
      entry=$desktop_entry
      if grep -q "libgsttauriasset" <<<"$files"; then
        echo "$2 still has the bundler's GStreamer plugin" >&2
        exit 1
      fi
      if grep -qx "/usr/share/applications/$bundler_entry" <<<"$files"; then
        echo "$2 still has /usr/share/applications/$bundler_entry" >&2
        exit 1
      fi
      ;;
  esac
  for f in "${binaries[@]/#//usr/bin/}" "$metainfo_path" "/usr/share/applications/$entry"; do
    grep -qx "$f" <<<"$files" || {
      echo "$2 has no $f" >&2
      exit 1
    }
  done
  echo "  $(basename "$2"): /usr/bin/{$(IFS=,; echo "${binaries[*]}")}, $metainfo_path, /usr/share/applications/$entry"
}

bundle="$target/release/bundle"
mkdir -p "$out"
echo "Release assets of Kodare $version ($arch) in $out:"
for b in ${bundles//,/ }; do
  case "$b" in
    rpm) copy "$bundle/rpm/Kodare-$version-1.$arch.rpm" "kodare-$version-1.$arch.rpm" "kodare-$arch.rpm" ;;
    deb) copy "$bundle/deb/Kodare_${version}_$debarch.deb" "kodare_${version}_$debarch.deb" "kodare-$debarch.deb" ;;
    appimage)
      # Tauri names it amd64 on x86_64 but aarch64 on ARM.
      app=$(compgen -G "$bundle/appimage/Kodare_${version}_*.AppImage" | head -1 || true)
      copy "${app:-$bundle/appimage/Kodare_${version}_$debarch.AppImage}" "kodare_${version}_$arch.AppImage" \
        "kodare-$arch.AppImage"
      chmod 755 "$out/kodare_${version}_$arch.AppImage" "$out/kodare-$arch.AppImage"
      embedded=$(build/appimage-tools.sh update-info "$out/kodare-$arch.AppImage")
      [ "$embedded" = "$update_info" ] ||
        { echo "the AppImage's update information is '$embedded', not '$update_info'" >&2; exit 1; }
      build/appimage-tools.sh zsync "$out/kodare-$arch.AppImage"
      ;;
    *) echo "unknown bundle: $b" >&2; exit 1 ;;
  esac
done
if [ "$build" = 1 ] && [[ ",$bundles," == *,appimage,* ]]; then
  echo "AppImage tools:"
  build/appimage-tools.sh check "$out/kodare-$arch.AppImage"
fi
echo "Contents:"
for b in ${bundles//,/ }; do
  case "$b" in
    rpm) check_contents rpm "$out/kodare-$arch.rpm" ;;
    deb) check_contents deb "$out/kodare-$debarch.deb" ;;
    appimage) check_contents appimage "$out/kodare-$arch.AppImage" ;;
  esac
done
if [ -n "$sign" ] && [ -f "$out/kodare-$version-1.$arch.rpm" ]; then
  RPM_SIGN_KEY="$sign" build/rpm-repo.sh sign "$out/kodare-$version-1.$arch.rpm"
  install -m 644 "$out/kodare-$version-1.$arch.rpm" "$out/kodare-$arch.rpm"
fi
# Over everything in the directory: several architectures can be collected in the same one.
sums
