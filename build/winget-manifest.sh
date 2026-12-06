#!/usr/bin/env bash
# Writes the winget manifests of a release (TASK-000132) from build/winget/*.yaml.in:
#
#   build/winget-manifest.sh <version> <SHA256SUMS of the Windows build> <out dir>
#
# The SHA256SUMS is the signed build's (build/release-windows.sh --sign): it must list
# kodare-<version>-windows-x64-setup.exe. The Windows workflow's attach job runs it; the owner submits the three files to
# microsoft/winget-pkgs (manifests/k/Kodare/Kodare/<version>/; the runbook).
set -euo pipefail

repo="$(cd "$(dirname "$0")/.." && pwd)"
usage="usage: build/winget-manifest.sh <version> <SHA256SUMS> <out dir>"
version=${1:?$usage}
sums=${2:?$usage}
out=${3:?$usage}
if ! [[ "$version" =~ ^[0-9]+\.[1-4]\.[0-9]+$ ]]; then
  echo "not a release version (YY.Q.B): $version" >&2
  exit 2
fi
file="kodare-$version-windows-x64-setup.exe"
sha=$(awk -v f="$file" '$2 == f || $2 == "*" f { print $1 }' "$sums")
if ! [[ "$sha" =~ ^[0-9a-f]{64}$ ]]; then
  echo "$sums lists no SHA-256 for $file" >&2
  exit 1
fi
mkdir -p "$out"
for t in "$repo"/build/winget/*.yaml.in; do
  name=$(basename "$t" .in)
  # The template's own header comment stays in the repository, not in the submitted manifest; the schema line stays
  # (winget validate warns, and exits non-zero, without it).
  awk '!/^#/ || /^# yaml-language-server:/' "$t" | sed -e "s/{{VERSION}}/$version/g" -e "s/{{SHA256_X64}}/${sha^^}/" \
    -e "s/{{DATE}}/${KODARE_RELEASE_DATE:-$(date -u +%F)}/" > "$out/$name"
done
ls "$out"
