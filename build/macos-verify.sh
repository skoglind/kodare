#!/usr/bin/env bash
# Checks that a macOS build of Kodare is sealed, on a Mac (codesign, hdiutil, ditto), for the system's bash 3.2:
#
#   build/macos-verify.sh <Kodare.app> <dir with the .dmg and .zip files from build/release-macos.sh>
#
# codesign --verify --deep --strict on the built Kodare.app, on the one in each .dmg (mounted read-only) and in each .zip
# (unpacked with ditto, as Finder does); each must also have Contents/_CodeSignature/CodeResources. An app whose bundle is
# not sealed (only the linker's signature on its arm64 binaries) is "damaged" for macOS on Apple silicon, with no "Open
# Anyway"; an ad hoc seal (tauri.macos.conf.json's signingIdentity "-") is enough for it.
set -euo pipefail

app=${1:?usage: build/macos-verify.sh <Kodare.app> <assets dir>}
dir=${2:?usage: build/macos-verify.sh <Kodare.app> <assets dir>}
work=$(mktemp -d)
mounted=""
cleanup() {
  if [ -n "$mounted" ]; then hdiutil detach "$mounted" -quiet || hdiutil detach "$mounted" -force -quiet || true; fi
  rm -rf "$work"
}
trap cleanup EXIT

verify() { # <Kodare.app> <what>
  echo "== $2"
  [ -d "$1" ] || { echo "$2: no Kodare.app at $1" >&2; exit 1; }
  [ -f "$1/Contents/_CodeSignature/CodeResources" ] ||
    { echo "$2: the bundle is not sealed (no Contents/_CodeSignature/CodeResources)" >&2; exit 1; }
  codesign --verify --deep --strict --verbose=2 "$1"
  codesign -dv "$1" 2>&1 | grep -E '^(Identifier|Format|CodeDirectory|Signature|Sealed Resources)'
}

verify "$app" "$app"
n=0
found=0
for dmg in "$dir"/*.dmg; do
  [ -f "$dmg" ] || continue
  n=$((n + 1))
  found=1
  mkdir "$work/dmg-$n"
  # "attach canceled" with no one to answer a prompt: skip the verify step and answer a licence
  # prompt, if any. Not `yes | hdiutil`: yes ends by a closed pipe, which pipefail makes the result.
  if ! hdiutil attach -readonly -nobrowse -noautoopen -noverify -noautofsck -mountpoint "$work/dmg-$n" "$dmg" >/dev/null < <(yes); then
    hdiutil imageinfo "$dmg" | head -40 >&2 || true
    echo "$(basename "$dmg"): hdiutil could not attach it" >&2
    exit 1
  fi
  mounted="$work/dmg-$n"
  verify "$mounted/Kodare.app" "$(basename "$dmg")"
  hdiutil detach "$mounted" -quiet || hdiutil detach "$mounted" -force -quiet
  mounted=""
done
for zip in "$dir"/*.zip; do
  [ -f "$zip" ] || continue
  n=$((n + 1))
  found=1
  ditto -x -k "$zip" "$work/zip-$n"
  verify "$work/zip-$n/Kodare.app" "$(basename "$zip")"
done
[ "$found" = 1 ] || { echo "no .dmg or .zip in $dir" >&2; exit 1; }
echo "Sealed: the app and every .dmg and .zip in $dir"
