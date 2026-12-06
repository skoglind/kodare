#!/usr/bin/env bash
# Builds Kodare for macOS on a Mac and collects the .dmg and the zipped .app with SHA256SUMS (TASK-000023, TASK-000024,
# PLAT-13, PLAT-14). The macOS counterpart of build/release.sh; it runs on macOS only (Xcode's command line tools:
# codesign, hdiutil, otool, lipo, ditto) and is written for the system's bash 3.2.
#
#   build/release-macos.sh [--target aarch64-apple-darwin|x86_64-apple-darwin|universal-apple-darwin]
#                          [--skip-build] [--out <dir>]
#
# The version <v> comes from build/version.sh, as for Linux. Output, beside SHA256SUMS (default
# <target-dir>/release-assets-macos):
#
#   kodare-<v>-macos-<arch>.dmg   kodare-macos-<arch>.dmg       (versioned and stable names; arch arm64, x86_64 or
#   kodare-<v>-macos-<arch>.zip   kodare-macos-<arch>.zip        universal; the .zip holds Kodare.app, made by ditto)
#
# The .app holds the four binaries in Contents/MacOS: kodare and kodare-statusline (the app's package, which Tauri
# bundles itself) and kodare-decision and kodare-task (their own workspace members: built here first, copied to
# src-tauri/binaries/<name>-<target> and bundled as Tauri's externalBin, so Tauri signs them with the app). The
# helpers must link nothing beyond the system's libraries (otool -L, as release.sh checks ldd on Linux).
#
# Unsigned (ad hoc: Tauri's default): macOS 15 opens such an app only through System Settings › Privacy & Security ›
# "Open Anyway". Signing, notarization and stapling are a separate step that runs none of the build's npm or cargo
# code (build/macos-sign.sh, the macOS workflow's `sign` job), as the release workflow keeps its key out of the Linux
# build. The owner's steps: .kodare/workspace/project/release-signing-runbook.md.
set -euo pipefail

repo="$(cd "$(dirname "$0")/.." && pwd)"
cd "$repo"
if [ "$(uname -s)" != Darwin ]; then
  echo "build/release-macos.sh runs on macOS only (build/release.sh builds the Linux packages)" >&2
  exit 1
fi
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
  universal-apple-darwin) arch=universal ;;
  *) echo "unsupported target: $target" >&2; exit 1 ;;
esac
out="${out:-$cargo_target/release-assets-macos}"
version=$(build/version.sh)
# The deployment target (tauri.macos.conf.json's minimumSystemVersion): color-mix() needs Safari 16.2, i.e. macOS 13.
export MACOSX_DEPLOYMENT_TARGET=13.0

helpers="kodare-decision kodare-task"
bundle_dir="$cargo_target/$target/release/bundle"

# Builds the helpers for one target triple and copies them where Tauri's externalBin looks.
build_helpers() { # <triple>
  KODARE_VERSION="$version" CARGO_TARGET_DIR="$cargo_target" \
    cargo build --release --locked --manifest-path src-tauri/Cargo.toml --target "$1" -p kodare-decision -p kodare-task
}

# Fails unless the binary links only the system's libraries (no AppKit, WebKit or a library from Homebrew). The
# library lines are the indented ones: a universal binary has a header line per architecture (TASK-000122).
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
  if [ "$target" = universal-apple-darwin ]; then
    for t in aarch64-apple-darwin x86_64-apple-darwin; do build_helpers "$t"; done
    for h in $helpers; do
      lipo -create -output "src-tauri/binaries/$h-$target" \
        "$cargo_target/aarch64-apple-darwin/release/$h" "$cargo_target/x86_64-apple-darwin/release/$h"
    done
  else
    build_helpers "$target"
    for h in $helpers; do
      cp "$cargo_target/$target/release/$h" "src-tauri/binaries/$h-$target"
    done
  fi
  for h in $helpers; do check_links "src-tauri/binaries/$h-$target"; done
  # Up to three tries: hdiutil on GitHub's macOS runners at times cannot eject the .dmg's interstitial image
  # ("couldn't eject disk2 - Resource busy"), which fails bundle_dmg.sh; a retry compiles nothing again, and
  # bundle_dmg.sh itself detaches an interstitial image left mounted (no other disk image is touched).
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
for b in kodare kodare-statusline $helpers; do
  [ -x "$app/Contents/MacOS/$b" ] || { echo "$app has no Contents/MacOS/$b" >&2; exit 1; }
done
check_links "$app/Contents/MacOS/kodare-statusline"
if [ "$target" = universal-apple-darwin ]; then
  # Each of the four binaries holds both architectures (Tauri lipos the app's, this script the helpers').
  for b in kodare kodare-statusline $helpers; do
    lipo "$app/Contents/MacOS/$b" -verify_arch arm64 x86_64 ||
      { echo "$app/Contents/MacOS/$b is not universal: $(lipo -archs "$app/Contents/MacOS/$b")" >&2; exit 1; }
  done
  echo "  universal: arm64 and x86_64 in each binary"
fi
echo "  Kodare.app: Contents/MacOS/{kodare,kodare-statusline,kodare-decision,kodare-task}"
dmg=$(ls "$bundle_dir/dmg/"Kodare_"$version"_*.dmg 2>/dev/null | head -1 || true)
[ -n "$dmg" ] || { echo "missing the .dmg in $bundle_dir/dmg (was it built?)" >&2; exit 1; }

mkdir -p "$out"
copy() { # <source> <versioned name> <stable name>
  cp "$1" "$out/$2"
  cp "$1" "$out/$3"
  echo "  $2, $3"
}
echo "Release assets of Kodare $version (macOS $arch) in $out:"
copy "$dmg" "kodare-$version-macos-$arch.dmg" "kodare-macos-$arch.dmg"
zip="$cargo_target/kodare-macos-$arch.zip"
rm -f "$zip"
ditto -c -k --keepParent "$app" "$zip"
copy "$zip" "kodare-$version-macos-$arch.zip" "kodare-macos-$arch.zip"
(cd "$out" && ls | grep -v '^SHA256SUMS$' | sort | xargs shasum -a 256 >SHA256SUMS)
echo "  SHA256SUMS"
