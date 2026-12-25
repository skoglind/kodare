#!/usr/bin/env bash
# Puts the files of every build of a release in one folder, each checked against its own build's SHA256SUMS:
#
#   build/gather-release.sh <built dir> <out dir> "<other systems>"
#
# <built dir> holds linux-x86_64 and linux-aarch64, and for the other systems (release.yml's OTHER_SYSTEMS) windows,
# macos-x86_64 and macos-arm64. It fails when a build lacks a file the README, the manual or the website links
# (releases/latest/download/<stable name>), and when two builds have a file of the same name.
set -euo pipefail

[ $# -eq 3 ] || { sed -n '4p' "$0" | sed 's/^# *//' >&2; exit 2; }
built=$1 out=$2 others=$3

stable() { # <system>
  case "$1" in
    linux-x86_64) echo kodare-x86_64.rpm kodare-amd64.deb kodare-x86_64.AppImage kodare-x86_64.AppImage.zsync ;;
    linux-aarch64) echo kodare-aarch64.rpm kodare-arm64.deb kodare-aarch64.AppImage kodare-aarch64.AppImage.zsync ;;
    windows) echo kodare-windows-x64-setup.exe kodare-windows-x64.zip ;;
    macos-*) echo "kodare-$1.dmg" "kodare-$1.zip" ;;
    *) echo "no system '$1' in a release" >&2; return 1 ;;
  esac
}

mkdir -p "$out"
for system in linux-x86_64 linux-aarch64 $others; do
  names=$(stable "$system")
  dir=$built/$system
  (cd "$dir" && sha256sum --quiet --strict -c SHA256SUMS >&2)
  for name in $names; do
    [ -s "$dir/$name" ] || { echo "$system: no $name" >&2; exit 1; }
  done
  for path in "$dir"/*; do
    f=$(basename "$path")
    [ "$f" != SHA256SUMS ] || continue
    awk -v f="$f" '$2 == f || $2 == "*" f { found = 1 } END { exit !found }' "$dir/SHA256SUMS" ||
      { echo "$system: SHA256SUMS does not name $f" >&2; exit 1; }
    [ ! -e "$out/$f" ] || { echo "$system: $f is there already" >&2; exit 1; }
    mv "$path" "$out/$f"
  done
  echo "  $system: $names"
done
