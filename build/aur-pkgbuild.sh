#!/usr/bin/env bash
# The AUR package kodare-bin (T-INV-83, PLAT-10, DEC-000016): writes its PKGBUILD and .SRCINFO for one release, from
# the release's SHA256SUMS:
#
#   build/aur-pkgbuild.sh [--pkgrel <n>] <version> <SHA256SUMS> <out dir>
#
# <version> is the release's package version (26.4.373, the tag without its v); <SHA256SUMS> must list the release's
# versioned .deb files, kodare_<version>_amd64.deb and kodare_<version>_arm64.deb. The package repackages them: its
# sources are those files on the GitHub release, checked with their SHA-256 from SHA256SUMS, and package() unpacks the
# .deb's data into the package (the same /usr/bin, desktop file and icons as the .deb), with the licence files moved
# to /usr/share/licenses/kodare-bin. --pkgrel (default 1) is for a change of the PKGBUILD alone, without a new
# release.
#
# .SRCINFO is written from the same values as the PKGBUILD, in the order `makepkg --printsrcinfo` writes it, so no
# makepkg is needed (the release workflow runs on Ubuntu); build/install-test.sh's target arch-aur compares the two in
# an Arch Linux container, builds the package with makepkg, checks it with namcap and installs it with pacman.
#
# The release workflow's aur job runs this for every v* release and pushes the result to the AUR when the secret
# AUR_SSH_KEY is set (.github/workflows/release.yml).
set -euo pipefail

usage() {
  echo "usage: build/aur-pkgbuild.sh [--pkgrel <n>] <version> <SHA256SUMS> <out dir>" >&2
  exit 2
}

pkgrel=1
args=()
while [ $# -gt 0 ]; do
  case "$1" in
    --pkgrel) pkgrel=${2:-}; [ $# -ge 2 ] || usage; shift ;;
    -h | --help) usage ;;
    -*) usage ;;
    *) args+=("$1") ;;
  esac
  shift
done
[ "${#args[@]}" -eq 3 ] || usage
version=${args[0]} sums=${args[1]} out=${args[2]}

[[ "$version" =~ ^[0-9]{1,6}\.[0-9]{1,6}\.[0-9]{1,6}$ ]] ||
  { echo "aur-pkgbuild: '$version' is not a release version (26.4.373)" >&2; exit 1; }
[[ "$pkgrel" =~ ^[1-9][0-9]{0,3}$ ]] || { echo "aur-pkgbuild: --pkgrel must be a positive number" >&2; exit 1; }
[ -f "$sums" ] || { echo "aur-pkgbuild: no file $sums" >&2; exit 1; }

# The SHA-256 SHA256SUMS lists for a file (sha256sum's text or binary form), exactly once.
sum_of() { # <file name>
  local found
  found=$(awk -v f="$1" '($2 == f || $2 == "*" f) && $1 ~ /^[0-9a-fA-F]+$/ && length($1) == 64 { print tolower($1) }' "$sums")
  [ -n "$found" ] || { echo "aur-pkgbuild: $sums lists no SHA-256 for $1" >&2; return 1; }
  [ "$(printf '%s\n' "$found" | sort -u | wc -l)" = 1 ] ||
    { echo "aur-pkgbuild: $sums lists $1 with different SHA-256" >&2; return 1; }
  printf '%s\n' "$found" | head -n 1
}
sum_x86_64=$(sum_of "kodare_${version}_amd64.deb")
sum_aarch64=$(sum_of "kodare_${version}_arm64.deb")

# The package's values, for both files. depends: the .deb's Depends (curl, libdbus-1-3, libwebkit2gtk-4.1-0,
# libgtk-3-0, libc6) under their Arch Linux names, plus what namcap finds: every library the binaries link directly
# (cairo, gdk-pixbuf2, glib2 and libsoup3 for the app; libgcc_s from libgcc, which Arch Linux ARM has too) and
# hicolor-icon-theme for the icons' folders. curl is for Anthropic's installer of Claude Code (README › Requirements),
# which namcap cannot see. The WebKit web-process sandbox (D-248) needs no optdepends: Arch's webkit2gtk-4.1 depends on
# bubblewrap and xdg-dbus-proxy. optdepends: what Kodare uses when it is there (README › Requirements).
pkgname=kodare-bin
pkgdesc='Terminal-centric engineering workspace around Claude Code (the release .deb)'
url='https://kodare.app'
arch=(x86_64 aarch64)
license=('LicenseRef-MIT-with-Commons-Clause')
depends=(cairo curl dbus gdk-pixbuf2 glib2 glibc gtk3 hicolor-icon-theme libgcc libsoup3 webkit2gtk-4.1)
optdepends=(
  'git: the Git widget, diffs and blame'
  'github-cli: pull requests'
)
provides=(kodare)
conflicts=(kodare)
# Release binaries as built: no stripping, no debug package.
options=('!strip' '!debug')
release="https://github.com/skoglind/kodare/releases/download/v$version"
source_x86_64="$pkgname-$version-amd64.deb::$release/kodare_${version}_amd64.deb"
source_aarch64="$pkgname-$version-arm64.deb::$release/kodare_${version}_arm64.deb"

# Single-quoted for bash (none of the values holds a single quote).
quote() { printf "'%s'" "$1"; }
list() { # <values...>: 'a' 'b'
  local v first=1
  for v in "$@"; do
    [ "$first" = 1 ] || printf ' '
    quote "$v"
    first=0
  done
}

mkdir -p "$out"
{
  echo "# Maintainer: Fredrik Skoglind <info at kodare dot app>"
  echo "# Written by build/aur-pkgbuild.sh (https://github.com/skoglind/kodare) for each release; changes belong there."
  echo
  echo "pkgname=$pkgname"
  echo "pkgver=$version"
  echo "pkgrel=$pkgrel"
  echo "pkgdesc=$(quote "$pkgdesc")"
  echo "arch=($(list "${arch[@]}"))"
  echo "url=$(quote "$url")"
  echo "license=($(list "${license[@]}"))"
  echo "depends=($(list "${depends[@]}"))"
  echo "optdepends=("
  for o in "${optdepends[@]}"; do echo "  $(quote "$o")"; done
  echo ")"
  echo "provides=($(list "${provides[@]}"))"
  echo "conflicts=($(list "${conflicts[@]}"))"
  echo "options=($(list "${options[@]}"))"
  # The URLs name $pkgver, so a reader sees the pattern; .SRCINFO has them expanded.
  echo "source_x86_64=(\"\$pkgname-\$pkgver-amd64.deb::https://github.com/skoglind/kodare/releases/download/v\$pkgver/kodare_\${pkgver}_amd64.deb\")"
  echo "source_aarch64=(\"\$pkgname-\$pkgver-arm64.deb::https://github.com/skoglind/kodare/releases/download/v\$pkgver/kodare_\${pkgver}_arm64.deb\")"
  echo "sha256sums_x86_64=($(quote "$sum_x86_64"))"
  echo "sha256sums_aarch64=($(quote "$sum_aarch64"))"
  cat <<'EOF'

package() {
  # makepkg has unpacked the .deb (an ar archive) into $srcdir: debian-binary, control.tar.*, data.tar.*.
  bsdtar -xpf "$srcdir"/data.tar.* -C "$pkgdir"
  # The licences where Arch Linux keeps them, under the package's name.
  install -d "$pkgdir/usr/share/licenses/$pkgname"
  mv "$pkgdir/usr/share/doc/kodare/LICENSE" "$pkgdir/usr/share/doc/kodare/third-party-licenses.txt" \
    "$pkgdir/usr/share/licenses/$pkgname/"
  rmdir --ignore-fail-on-non-empty "$pkgdir/usr/share/doc/kodare" "$pkgdir/usr/share/doc"
}
EOF
} >"$out/PKGBUILD"

# .SRCINFO in makepkg's order: pkgbase with its values (tab-indented), the architecture-specific ones after the
# common ones, then each pkgname.
{
  echo "pkgbase = $pkgname"
  printf '\t%s = %s\n' pkgdesc "$pkgdesc" pkgver "$version" pkgrel "$pkgrel" url "$url"
  for v in "${arch[@]}"; do printf '\tarch = %s\n' "$v"; done
  for v in "${license[@]}"; do printf '\tlicense = %s\n' "$v"; done
  for v in "${depends[@]}"; do printf '\tdepends = %s\n' "$v"; done
  for v in "${optdepends[@]}"; do printf '\toptdepends = %s\n' "$v"; done
  for v in "${provides[@]}"; do printf '\tprovides = %s\n' "$v"; done
  for v in "${conflicts[@]}"; do printf '\tconflicts = %s\n' "$v"; done
  for v in "${options[@]}"; do printf '\toptions = %s\n' "$v"; done
  printf '\tsource_x86_64 = %s\n\tsha256sums_x86_64 = %s\n' "$source_x86_64" "$sum_x86_64"
  printf '\tsource_aarch64 = %s\n\tsha256sums_aarch64 = %s\n' "$source_aarch64" "$sum_aarch64"
  echo
  echo "pkgname = $pkgname"
} >"$out/.SRCINFO"

echo "$out/PKGBUILD, $out/.SRCINFO: $pkgname $version-$pkgrel"
