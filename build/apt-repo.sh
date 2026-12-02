#!/usr/bin/env bash
# Writes Kodare's signed apt repository (T-INV-24, PLAT-04, DEC-000013):
#
#   build/apt-repo.sh [--keep <n>] <deb dir> <out dir>
#
# From the versioned .deb files in <deb dir> (kodare_<v>_amd64.deb, kodare_<v>_arm64.deb, any versions) it writes a
# `dists/` repository with one suite and one component (sources line: URIs https://kodare.app/apt/, Suites stable,
# Components main):
#
#   <out dir>/dists/stable/main/binary-<arch>/Packages, Packages.gz   the newest <n> versions per architecture
#   <out dir>/dists/stable/Release, InRelease, Release.gpg            signed (clear-signed and detached, SHA512)
#   <out dir>/kodare.asc                                              the public key (armoured; apt's Signed-By)
#   <out dir>/kodare.sources                                          the deb822 sources file for users
#
# The packages are not copied. Each one's Filename is pool/v<v>/<file>, relative to the repository base as apt
# requires (it takes no absolute URLs there); the site answers /apt/pool/:tag/:file with a 302 to
# https://github.com/skoglind/kodare/releases/download/:tag/:file, the asset of the GitHub release of tag v<v> (the
# release workflow writes that rule to the site's _redirects). apt follows the redirect and GitHub's own; it checks
# each package's SHA256 from the signed Packages, so the .deb files need no signature of their own.
# The newest <n> versions are listed (default 5), so `apt install kodare=<version>` reaches the older ones.
#
# The key is the dnf repository's (DEC-000013): RPM_SIGN_KEY (fingerprint, key ID or user ID of a secret key in the
# GnuPG keyring) is required; RPM_SIGN_PASSPHRASE_FILE, when set, is a file with the key's passphrase (CI); otherwise
# gpg-agent asks for it. Needs dpkg-deb (dpkg), gpg, gpgv, gzip and coreutils.
set -euo pipefail

usage() {
  sed -n '3,4p' "$0" | sed 's/^# *//' >&2
  exit 2
}
key=${RPM_SIGN_KEY:?RPM_SIGN_KEY must name the signing key}
extra=()
if [ -n "${RPM_SIGN_PASSPHRASE_FILE:-}" ]; then
  extra=(--batch --pinentry-mode loopback --passphrase-file "$RPM_SIGN_PASSPHRASE_FILE")
fi

keep=5
while [ $# -gt 0 ]; do
  case "$1" in
    --keep) keep=${2:?--keep needs a number}; shift ;;
    -*) usage ;;
    *) break ;;
  esac
  shift
done
[ $# -eq 2 ] || usage
src=$1
out=$2
suite=stable
component=main
archs=(amd64 arm64)

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
gpg --batch --armor --export "$key" >"$tmp/kodare.asc"
[ -s "$tmp/kodare.asc" ] || { echo "no public key for $key" >&2; exit 1; }
gpg --batch --export "$key" >"$tmp/kodare.kbx"

dist=$tmp/repo/dists/$suite
listed=0
for arch in "${archs[@]}"; do
  dir=$dist/$component/binary-$arch
  mkdir -p "$dir"
  : >"$dir/Packages"
  # Newest first by version (sort -V on the file names), at most $keep of them.
  mapfile -t files < <(find "$src" -maxdepth 1 -name "kodare_*_$arch.deb" -printf '%f\n' | sort -rV | head -n "$keep")
  for f in "${files[@]}"; do
    v=${f#kodare_}
    v=${v%_"$arch".deb}
    # The file name must say what the package says: apt installs what Packages promises.
    [ "$(dpkg-deb --field "$src/$f" Package)" = kodare ] || { echo "$f: not the kodare package" >&2; exit 1; }
    [ "$(dpkg-deb --field "$src/$f" Version)" = "$v" ] || { echo "$f: version is not $v" >&2; exit 1; }
    [ "$(dpkg-deb --field "$src/$f" Architecture)" = "$arch" ] || { echo "$f: architecture is not $arch" >&2; exit 1; }
    {
      dpkg-deb --field "$src/$f"
      echo "Filename: pool/v$v/$f"
      echo "Size: $(stat -c %s "$src/$f")"
      echo "SHA256: $(sha256sum "$src/$f" | cut -d' ' -f1)"
      echo
    } >>"$dir/Packages"
    listed=$((listed + 1))
  done
  gzip -9n <"$dir/Packages" >"$dir/Packages.gz"
  echo "  $arch: ${files[*]:-(none)}"
done
[ "$listed" -gt 0 ] || { echo "no kodare_<version>_<arch>.deb in $src" >&2; exit 1; }

{
  echo "Origin: Kodare"
  echo "Label: Kodare"
  echo "Suite: $suite"
  echo "Codename: $suite"
  echo "Date: $(LC_ALL=C date -u '+%a, %d %b %Y %H:%M:%S UTC')"
  echo "Architectures: ${archs[*]}"
  echo "Components: $component"
  echo "Description: Kodare packages (https://kodare.app)"
  echo "SHA256:"
  (cd "$dist" && find "$component" -type f | sort | while read -r f; do
    printf ' %s %16d %s\n' "$(sha256sum "$f" | cut -d' ' -f1)" "$(stat -c %s "$f")" "$f"
  done)
} >"$dist/Release"
gpg --batch --yes --local-user "$key" "${extra[@]}" --digest-algo SHA512 --clearsign --output "$dist/InRelease" \
  "$dist/Release"
gpg --batch --yes --local-user "$key" "${extra[@]}" --digest-algo SHA512 --armor --detach-sign \
  --output "$dist/Release.gpg" "$dist/Release"
# Checked the way apt checks them: gpgv against a keyring of only the public key.
gpgv --quiet --keyring "$tmp/kodare.kbx" "$dist/InRelease" 2>/dev/null || { echo "InRelease: signature check failed" >&2; exit 1; }
gpgv --quiet --keyring "$tmp/kodare.kbx" "$dist/Release.gpg" "$dist/Release" 2>/dev/null ||
  { echo "Release.gpg: signature check failed" >&2; exit 1; }

cat >"$tmp/repo/kodare.sources" <<'EOF'
# Kodare's apt repository (https://kodare.app). Install it with
#   sudo install -d -m 0755 /etc/apt/keyrings
#   sudo wget -qO /etc/apt/keyrings/kodare.asc https://kodare.app/apt/kodare.asc
#   sudo wget -qO /etc/apt/sources.list.d/kodare.sources https://kodare.app/apt/kodare.sources
# then: sudo apt update && sudo apt install kodare
# The repository is signed with "Kodare packages <info@kodare.app>"; the packages themselves are downloaded from the
# project's GitHub releases.
Types: deb
URIs: https://kodare.app/apt/
Suites: stable
Components: main
Signed-By: /etc/apt/keyrings/kodare.asc
EOF
cp "$tmp/kodare.asc" "$tmp/repo/kodare.asc"

mkdir -p "$out"
rm -rf "${out:?}/dists"
cp -r "$tmp/repo/." "$out/"
