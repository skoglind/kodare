#!/usr/bin/env bash
# Signs, notarizes and staples a macOS build of Kodare (TASK-000024, PLAT-14), on a Mac (codesign, hdiutil, xcrun
# notarytool / stapler, ditto), for the system's bash 3.2:
#
#   build/macos-sign.sh [--rehearse] <kodare-…-macos-<arch>.zip from build/release-macos.sh> <out dir>
#
# --rehearse (the macOS workflow's rehearse job, in the owner's private repository): every step but Apple's — signs
# with whatever identity APPLE_SIGNING_IDENTITY names (a throw-away self-signed one there), with the same hardened
# runtime and entitlements, and skips notarization, stapling and Gatekeeper's assessment (which only an Apple-issued
# identity passes). It proves the signing and that the hardened-runtime app still starts, before the owner pays Apple.
#
# It runs none of the build's npm or cargo code: the macOS workflow's `sign` job gets the unsigned .app from the
# `build` job, so the signing identity and Apple's credentials never meet dependency code (as release.yml keeps its
# key out of the Linux build). Steps, inside out:
#
#   1. the helpers in Contents/MacOS (kodare-statusline, kodare-decision, kodare-task), then the app itself, signed
#      with the "Developer ID Application" identity, the hardened runtime, a secure timestamp and
#      src-tauri/macos/Entitlements.plist; checked with codesign --verify --strict;
#   2. the app notarized (notarytool, waiting for Apple's answer) and its ticket stapled;
#   3. a .dmg made of the stapled app and a link to /Applications (hdiutil, UDZO), signed, notarized and stapled;
#      Gatekeeper's assessment (spctl) must accept both;
#   4. kodare-<v>-macos-<arch>.dmg / .zip and the stable names, with SHA256SUMS, in <out dir>.
#
# The environment: APPLE_SIGNING_IDENTITY (the identity's name, in an unlocked keychain on the search list:
# build/macos-keychain.sh import puts it there from APPLE_CERTIFICATE), and for notarization either APPLE_API_KEY +
# APPLE_API_ISSUER + APPLE_API_KEY_PATH (an App Store Connect API key, preferred) or APPLE_ID + APPLE_PASSWORD (an
# app-specific password) + APPLE_TEAM_ID. The owner's steps: .kodare/workspace/project/release-signing-runbook.md.
set -euo pipefail

repo="$(cd "$(dirname "$0")/.." && pwd)"
rehearse=0
if [ "${1:-}" = --rehearse ]; then
  rehearse=1
  shift
fi
zip=${1:?usage: build/macos-sign.sh [--rehearse] <app zip> <out dir>}
out=${2:?usage: build/macos-sign.sh [--rehearse] <app zip> <out dir>}
identity=${APPLE_SIGNING_IDENTITY:?APPLE_SIGNING_IDENTITY is not set (see the runbook)}
entitlements="$repo/src-tauri/macos/Entitlements.plist"
name=$(basename "$zip" .zip)
case "$name" in
  kodare-*-macos-*) ;;
  *) echo "expected kodare-<v>-macos-<arch>.zip, got $name.zip" >&2; exit 2 ;;
esac
version=${name#kodare-}
version=${version%-macos-*}
arch=${name##*-macos-}

if [ "$rehearse" = 1 ]; then
  notarize() { echo "(rehearsal: not notarized: $1)"; }
elif [ -n "${APPLE_API_KEY:-}" ] && [ -n "${APPLE_API_ISSUER:-}" ] && [ -n "${APPLE_API_KEY_PATH:-}" ]; then
  notarize() { xcrun notarytool submit "$1" --key "$APPLE_API_KEY_PATH" --key-id "$APPLE_API_KEY" \
    --issuer "$APPLE_API_ISSUER" --wait; }
elif [ -n "${APPLE_ID:-}" ] && [ -n "${APPLE_PASSWORD:-}" ] && [ -n "${APPLE_TEAM_ID:-}" ]; then
  notarize() { xcrun notarytool submit "$1" --apple-id "$APPLE_ID" --password "$APPLE_PASSWORD" \
    --team-id "$APPLE_TEAM_ID" --wait; }
else
  echo "no notarization credentials (APPLE_API_KEY… or APPLE_ID…; see the runbook)" >&2
  exit 1
fi

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
ditto -x -k "$zip" "$work/app"
app="$work/app/Kodare.app"
[ -d "$app" ] || { echo "$zip holds no Kodare.app" >&2; exit 1; }

sign() { # <path>
  codesign --force --options runtime --timestamp --entitlements "$entitlements" --sign "$identity" "$1"
}
echo "Signing Kodare $version (macOS $arch) as $identity"
for b in kodare-statusline kodare-decision kodare-task; do
  [ -x "$app/Contents/MacOS/$b" ] || { echo "Kodare.app has no Contents/MacOS/$b" >&2; exit 1; }
  sign "$app/Contents/MacOS/$b"
done
sign "$app"
codesign --verify --strict --deep --verbose=2 "$app"

echo "Notarizing the app"
ditto -c -k --keepParent "$app" "$work/notarize.zip"
notarize "$work/notarize.zip"
if [ "$rehearse" = 0 ]; then
  xcrun stapler staple "$app"
  spctl --assess --type execute --verbose=2 "$app"
fi

echo "Making, signing and notarizing the .dmg"
mkdir "$work/dmg"
ditto "$app" "$work/dmg/Kodare.app"
ln -s /Applications "$work/dmg/Applications"
dmg="$work/Kodare.dmg"
hdiutil create -volname Kodare -srcfolder "$work/dmg" -ov -format UDZO "$dmg"
codesign --force --timestamp --sign "$identity" "$dmg"
notarize "$dmg"
if [ "$rehearse" = 0 ]; then
  xcrun stapler staple "$dmg"
  spctl --assess --type open --context context:primary-signature --verbose=2 "$dmg"
fi

mkdir -p "$out"
ditto -c -k --keepParent "$app" "$work/signed.zip"
for f in "kodare-$version-macos-$arch" "kodare-macos-$arch"; do
  cp "$dmg" "$out/$f.dmg"
  cp "$work/signed.zip" "$out/$f.zip"
done
(cd "$out" && ls | grep -v '^SHA256SUMS$' | sort | xargs shasum -a 256 >SHA256SUMS)
if [ "$rehearse" = 1 ]; then
  echo "Signed (rehearsal: not notarized, not stapled): $out"
else
  echo "Signed, notarized and stapled: $out"
fi
ls -l "$out"
