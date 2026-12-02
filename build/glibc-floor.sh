#!/usr/bin/env bash
# Asserts the glibc floor of release files (T-INV-22, PLAT-02, DEC-000016): every ELF file given, or found under a
# directory given, or inside an AppImage given (extracted with its own runtime, which needs no FUSE), may reference
# glibc symbol versions up to <max> only:
#
#   build/glibc-floor.sh <max> <file | directory | .AppImage>...
#
#   build/glibc-floor.sh 2.34 src-tauri/target/release/{kodare,kodare-statusline,kodare-decision}
#   build/glibc-floor.sh 2.35 release-assets/kodare-x86_64.AppImage
#
# The release workflow runs it after the build with the floors Kodare promises (Ubuntu 22.04 / Debian 12): the three
# binaries need at most glibc 2.34, the AppImage (its bundled WebKitGTK, GTK and their libraries from Ubuntu 22.04)
# at most 2.35. A build on a newer base fails here instead of shipping packages that do not start on the floor.
# Prints each file's highest version (objdump -T, binutils) and exits 1 when one is above <max>.
set -euo pipefail

if [ $# -lt 2 ] || ! [[ "$1" =~ ^[0-9]+(\.[0-9]+)+$ ]]; then
  echo "usage: build/glibc-floor.sh <max glibc version, e.g. 2.34> <file | directory | .AppImage>..." >&2
  exit 2
fi
max=$1
shift
command -v objdump >/dev/null || { echo "glibc-floor: objdump (binutils) is missing" >&2; exit 1; }

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

# The highest GLIBC_x.y[.z] a dynamic ELF file references (empty for a static one or one without glibc symbols).
highest() {
  { objdump -T "$1" 2>/dev/null || true; } | { grep -oE 'GLIBC_[0-9]+(\.[0-9]+)+' || true; } | sed 's/^GLIBC_//' | sort -uV |
    tail -n 1
}
is_elf() { [ -f "$1" ] && [ ! -L "$1" ] && [ "$(LC_ALL=C head -c 4 "$1" 2>/dev/null)" = $'\177ELF' ]; }

checked=0
failed=0
check() { # <ELF file> <name to print>
  local v
  v=$(highest "$1")
  checked=$((checked + 1))
  [ -n "$v" ] || return 0
  if [ "$(printf '%s\n%s\n' "$v" "$max" | sort -V | tail -n 1)" != "$max" ]; then
    echo "  $2: GLIBC_$v > $max" >&2
    failed=$((failed + 1))
  elif [ "${verbose:-1}" = 1 ]; then
    echo "  $2: GLIBC_$v"
  fi
}
check_tree() { # <directory> <prefix to print>
  local f
  while IFS= read -r -d '' f; do
    if is_elf "$f"; then check "$f" "$2${f#"$1"/}"; fi
  done < <(find "$1" -type f -print0 | sort -z)
}

echo "glibc floor $max:"
for path in "$@"; do
  if [ -d "$path" ]; then
    before=$failed
    verbose=0 check_tree "$path" "$path/"
    [ "$failed" = "$before" ] && echo "  $path/: every ELF file at most GLIBC_$max"
  elif [[ "$path" == *.AppImage ]]; then
    [ -f "$path" ] || { echo "glibc-floor: no such file: $path" >&2; exit 1; }
    dir="$tmp/$(basename "$path")"
    mkdir -p "$dir"
    abs=$(realpath "$path")
    (cd "$dir" && "$abs" --appimage-extract >/dev/null)
    [ -d "$dir/squashfs-root" ] || { echo "glibc-floor: $path did not extract" >&2; exit 1; }
    before=$failed
    verbose=0 check_tree "$dir/squashfs-root" "$(basename "$path"):/"
    [ "$failed" = "$before" ] && echo "  $(basename "$path"): every ELF file inside at most GLIBC_$max"
  elif [ ! -e "$path" ]; then
    echo "glibc-floor: no such file: $path" >&2
    exit 1
  elif is_elf "$path"; then
    check "$path" "$path"
  else
    echo "glibc-floor: not an ELF file, directory or AppImage: $path" >&2
    exit 1
  fi
done
if [ "$failed" -gt 0 ]; then
  echo "glibc-floor: $failed of $checked ELF files need a glibc newer than $max" >&2
  exit 1
fi
echo "  $checked ELF files checked"
