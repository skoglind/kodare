#!/usr/bin/env bash
# Builds Kodare for macOS on a Mac and collects the .dmg and the zipped .app with SHA256SUMS. It needs Xcode's command
# line tools (codesign, hdiutil, otool, ditto) and is written for the system's bash 3.2.
#
#   build/release-macos.sh [--target aarch64-apple-darwin|x86_64-apple-darwin] [--skip-build]
#                          [--out <dir>]
#
# The version <v> comes from build/version.sh, as for Linux. Output, beside SHA256SUMS (default
# <target-dir>/release-assets-macos):
#
#   kodare-<v>-macos-<arch>.dmg   kodare-macos-<arch>.dmg       (versioned and stable names; arch arm64 or x86_64;
#   kodare-<v>-macos-<arch>.zip   kodare-macos-<arch>.zip        the .zip holds Kodare.app, made by ditto)
#
# The .app holds the five binaries in Contents/MacOS. Tauri bundles kodare, kodare-statusline and kodare-service itself; the helpers are
# built here first and bundled as Tauri's externalBin, so Tauri signs them with the app. They must link nothing beyond
# the system's libraries.
#
# Unsigned, but sealed with an ad hoc signature: tauri.macos.conf.json's signingIdentity "-" makes Tauri sign the helpers
# and the app before it makes the .dmg. Without it an arm64 app is "damaged" for macOS (build/macos-verify.sh checks the
# seal). macOS 15 opens such an app only through System Settings › Privacy & Security › "Open Anyway". There is no
# Developer ID signing, notarization or Homebrew cask.
set -euo pipefail

repo="$(cd "$(dirname "$0")/.." && pwd)"
cd "$repo"
if [ "$(uname -s)" != Darwin ]; then
  echo "build/release-macos.sh runs on macOS only (build/release.sh builds the Linux packages)" >&2
  exit 1
fi
. build/common.sh
target=""
build=1
cargo_target="${CARGO_TARGET_DIR:-$repo/src-tauri/target}"
out=""
while [ $# -gt 0 ]; do
  case "$1" in
    --target) target=${2:?--target needs a target triple}; shift ;;
    --skip-build) build=0 ;;
    --out) out=${2:?--out needs a directory}; shift ;;
    *)
      echo "usage: build/release-macos.sh [--target <triple>] [--skip-build] [--out <dir>]" >&2
      exit 2
      ;;
  esac
  shift
done
if [ -z "$target" ]; then
  case "$(uname -m)" in
    arm64) target=aarch64-apple-darwin ;;
    x86_64) target=x86_64-apple-darwin ;;
    *) echo "unsupported architecture: $(uname -m)" >&2; exit 1 ;;
  esac
fi
case "$target" in
  aarch64-apple-darwin) arch=arm64 ;;
  x86_64-apple-darwin) arch=x86_64 ;;
  *) echo "unsupported target: $target" >&2; exit 1 ;;
esac
out="${out:-$cargo_target/release-assets-macos}"
version=$(build/version.sh)
# tauri.macos.conf.json's minimumSystemVersion: color-mix() needs Safari 16.2, i.e. macOS 13.
export MACOSX_DEPLOYMENT_TARGET=13.0

bundle_dir="$cargo_target/$target/release/bundle"

# No AppKit, WebKit or a library from Homebrew. The library lines are the indented ones.
check_links() { # <binary>
  local libs
  libs=$(otool -L "$1" | awk '/^[[:space:]]/ {print $1}')
  if echo "$libs" | grep -vE '^/usr/lib/|^/System/Library/Frameworks/(CoreFoundation|Security|SystemConfiguration|CoreServices)\.framework/' | grep .; then
    echo "$1 links a library outside the system's (see above)" >&2
    exit 1
  fi
}

if [ "$build" = 1 ]; then
  echo "Building Kodare $version ($(build/version.sh display)) for $target"
  mkdir -p src-tauri/binaries
  KODARE_VERSION="$version" CARGO_TARGET_DIR="$cargo_target" \
    cargo build --release --locked --manifest-path src-tauri/Cargo.toml --target "$target" -p kodare-decision -p kodare-task
  for h in $helpers; do
    # Where Tauri's externalBin looks.
    cp "$cargo_target/$target/release/$h" "src-tauri/binaries/$h-$target"
    check_links "src-tauri/binaries/$h-$target"
  done
  # hdiutil on GitHub's macOS runners at times cannot eject the .dmg's interstitial image ("couldn't
  # eject disk2 - Resource busy"), which fails bundle_dmg.sh. A retry compiles nothing again, and
  # bundle_dmg.sh itself detaches the image left mounted.
  tries=0
  until KODARE_VERSION="$version" CARGO_TARGET_DIR="$cargo_target" npm run tauri build -- --target "$target" \
    --bundles app,dmg \
    --config "{\"version\":\"$version\",\"bundle\":{\"externalBin\":[\"binaries/kodare-decision\",\"binaries/kodare-task\"]}}"; do
    tries=$((tries + 1))
    [ "$tries" -lt 3 ] || { echo "tauri build failed three times" >&2; exit 1; }
    echo "tauri build failed (try $tries of 3); the .dmg step is retried in 15 s" >&2
    rm -f "$bundle_dir/dmg/"*.dmg "$bundle_dir/macos/"rw.*.dmg
    sleep 15
  done
fi

app="$bundle_dir/macos/Kodare.app"
[ -d "$app" ] || { echo "missing $app (was it built?)" >&2; exit 1; }
for b in kodare kodare-statusline kodare-service $helpers; do
  [ -x "$app/Contents/MacOS/$b" ] || { echo "$app has no Contents/MacOS/$b" >&2; exit 1; }
done
no_test_switches "$app/Contents/MacOS/kodare"
check_links "$app/Contents/MacOS/kodare-statusline"
check_links "$app/Contents/MacOS/kodare-service"
echo "  Kodare.app: Contents/MacOS/{kodare,kodare-statusline,kodare-service,kodare-decision,kodare-task}"
dmg=$(ls "$bundle_dir/dmg/"Kodare_"$version"_*.dmg 2>/dev/null | head -1 || true)
[ -n "$dmg" ] || { echo "missing the .dmg in $bundle_dir/dmg (was it built?)" >&2; exit 1; }

mkdir -p "$out"
echo "Release assets of Kodare $version (macOS $arch) in $out:"
copy "$dmg" "kodare-$version-macos-$arch.dmg" "kodare-macos-$arch.dmg"
zip="$cargo_target/kodare-macos-$arch.zip"
rm -f "$zip"
ditto -c -k --keepParent "$app" "$zip"
copy "$zip" "kodare-$version-macos-$arch.zip" "kodare-macos-$arch.zip"
sums
