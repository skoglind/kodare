#!/usr/bin/env bash
# Writes the Homebrew cask of a release (TASK-000024, PLAT-14) to stdout, from build/homebrew/kodare.rb.in:
#
#   build/homebrew-cask.sh <version> <SHA256SUMS of the arm64 build> <SHA256SUMS of the x86_64 build> > kodare.rb
#
# The SHA256SUMS are the signed builds' (build/macos-sign.sh): the .dmg files kodare-<version>-macos-<arch>.dmg must be
# listed in them. The macOS workflow's attach job runs it; the owner pushes the file to the tap repository
# (.kodare/workspace/project/release-signing-runbook.md).
set -euo pipefail

repo="$(cd "$(dirname "$0")/.." && pwd)"
version=${1:?usage: build/homebrew-cask.sh <version> <arm64 SHA256SUMS> <x86_64 SHA256SUMS>}
arm=${2:?usage: build/homebrew-cask.sh <version> <arm64 SHA256SUMS> <x86_64 SHA256SUMS>}
intel=${3:?usage: build/homebrew-cask.sh <version> <arm64 SHA256SUMS> <x86_64 SHA256SUMS>}
if ! [[ "$version" =~ ^[0-9]+\.[1-4]\.[0-9]+$ ]]; then
  echo "not a release version (YY.Q.B): $version" >&2
  exit 2
fi

sum() { # <SHA256SUMS> <file name>
  local s
  s=$(awk -v f="$2" '$2 == f || $2 == "*" f { print $1 }' "$1")
  if ! [[ "$s" =~ ^[0-9a-f]{64}$ ]]; then
    echo "$1 lists no SHA-256 for $2" >&2
    exit 1
  fi
  echo "$s"
}
sha_arm=$(sum "$arm" "kodare-$version-macos-arm64.dmg")
sha_intel=$(sum "$intel" "kodare-$version-macos-x86_64.dmg")
sed -e "s/@VERSION@/$version/" -e "s/@SHA256_ARM64@/$sha_arm/" -e "s/@SHA256_X86_64@/$sha_intel/" \
  "$repo/build/homebrew/kodare.rb.in"
