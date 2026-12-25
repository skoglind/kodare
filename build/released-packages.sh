#!/usr/bin/env bash
# Downloads packages of published releases, each checked against its release's signed SHA256SUMS, for the package
# repositories (apt lists a package by its checksum alone, under Kodare's signature):
#
#   build/released-packages.sh [--newest <n>] <tag> <out dir> <file name pattern>...
#
# Of <tag>, which must be signed; with --newest of the <n> newest signed releases, <tag> first (GitHub's list may not
# have it yet). A release without SHA256SUMS.asc (v26.4.373) is passed over there. A wrong signature, a changed package
# and one that SHA256SUMS does not name stop everything. <out dir> gets the packages and SHA256SUMS.<tag>.
#
# The release key's public part must be in the GnuPG keyring (RELEASE_SIGNER_FINGERPRINT; build/signing-key.sh).
set -euo pipefail

newest=""
if [ "${1:-}" = --newest ]; then
  newest=${2:?--newest needs a number}
  shift 2
fi
[ $# -ge 3 ] || { sed -n '5p' "$0" | sed 's/^# *//' >&2; exit 2; }
first=$1
out=$2
shift 2
wanted=()
for p in "$@"; do wanted+=(--pattern "$p"); done
here=$(cd "$(dirname "$0")" && pwd)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$out"

signed() { # <tag> <dir>: its sums and their signature, when it has both
  gh release download "$1" --dir "$2" --pattern SHA256SUMS --pattern SHA256SUMS.asc ||
    { echo "cannot download the SHA256SUMS of $1" >&2; exit 1; }
  [ -f "$2/SHA256SUMS.asc" ]
}

take() { # <tag> <dir>
  "$here/signing-key.sh" check-sums "$2/SHA256SUMS" >&2
  mkdir "$2/packages"
  gh release download "$1" --dir "$2/packages" "${wanted[@]}"
  local path f
  for path in "$2/packages"/*; do
    f=$(basename "$path")
    grep -qxF -e "$(sha256sum <"$path" | cut -d' ' -f1)  $f" "$2/SHA256SUMS" ||
      { echo "$f is not the file that SHA256SUMS of $1 names" >&2; exit 1; }
  done
  mv "$2/packages"/* "$out/"
  mv "$2/SHA256SUMS" "$out/SHA256SUMS.$1"
  echo "  $1"
}

tags=$first
[ -z "$newest" ] || tags=$({ echo "$first"; gh release list --exclude-drafts --limit 30 --json tagName --jq '.[].tagName'; } |
  grep '^v' | awk '!seen[$0]++')
taken=0
for tag in $tags; do
  dir=$tmp/$tag
  mkdir "$dir"
  if signed "$tag" "$dir"; then
    take "$tag" "$dir"
    taken=$((taken + 1))
  elif [ "$tag" = "$first" ]; then
    echo "$tag has no SHA256SUMS.asc" >&2
    exit 1
  else
    echo "  $tag: not signed, passed over"
  fi
  [ "$taken" -lt "${newest:-1}" ] || break
done
