#!/usr/bin/env bash
# Signs Kodare's RPMs and writes the metadata of its dnf repository:
#
#   build/rpm-repo.sh sign <file.rpm>...
#   build/rpm-repo.sh metadata [--keep <n>] [--baseurl <url>] <rpm dir> <out dir>
#
# sign      Adds an OpenPGP signature to each RPM in place (rpmsign --addsign) and checks it against the public key.
# metadata  Builds the repository metadata from the versioned RPMs in <rpm dir> (kodare-<v>-1.<arch>.rpm, any
#           versions and architectures): per architecture <out dir>/<arch>/repodata/ (createrepo_c), with
#           repomd.xml signed (repomd.xml.asc, for repo_gpgcheck), the public key as <out dir>/kodare.gpg and the
#           repository file for users as <out dir>/kodare.repo.
#           The newest <n> versions per architecture are listed (default 5), so `dnf downgrade` reaches the older
#           ones. The packages are not copied: each one's location is <baseurl>v<v>/<file> (xml:base in
#           primary.xml), by default the asset of the GitHub release of tag v<v>.
#
# The key: RPM_SIGN_KEY (fingerprint, key ID or user ID of a secret key in the GnuPG keyring) is required.
# RPM_SIGN_PASSPHRASE_FILE, when set, is a file with the key's passphrase (CI); otherwise gpg-agent asks for it.
# Needs rpmsign (Fedora: rpm-sign; Debian/Ubuntu: rpm), rpmkeys, gpg and, for metadata, createrepo_c
# (Fedora: createrepo_c; Debian/Ubuntu: createrepo-c).
set -euo pipefail

usage() {
  sed -n '4,5p' "$0" | sed 's/^# *//' >&2
  exit 2
}
key=${RPM_SIGN_KEY:?RPM_SIGN_KEY must name the signing key}
# rpmsign passes them on through a macro, so no spaces in the file name.
extra=()
if [ -n "${RPM_SIGN_PASSPHRASE_FILE:-}" ]; then
  case "$RPM_SIGN_PASSPHRASE_FILE" in *[[:space:]]*) echo "RPM_SIGN_PASSPHRASE_FILE: no spaces, please" >&2; exit 1 ;; esac
  extra=(--batch --pinentry-mode loopback --passphrase-file "$RPM_SIGN_PASSPHRASE_FILE")
fi

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
# Of only the signing key, for checking signatures without touching the system's rpm database.
gpg --batch --armor --export "$key" >"$tmp/kodare.gpg"
[ -s "$tmp/kodare.gpg" ] || { echo "no public key for $key" >&2; exit 1; }
mkdir "$tmp/rpmdb"
rpmkeys --dbpath "$tmp/rpmdb" --import "$tmp/kodare.gpg"

sign() {
  local f
  for f in "$@"; do
    rpmsign --define "_gpg_name $key" --define "_gpg_digest_algo sha256" \
      --define "_gpg_sign_cmd_extra_args ${extra[*]}" --addsign "$f" >/dev/null
    # rpmkeys -K says "digests OK" (exit 0) for an unsigned package too.
    rpmkeys --dbpath "$tmp/rpmdb" -K "$f" | grep -q 'signatures OK$' || { echo "$f: signature check failed" >&2; exit 1; }
    echo "  signed $(basename "$f")"
  done
}

metadata() {
  local keep=5 baseurl=https://github.com/skoglind/kodare/releases/download/
  while [ $# -gt 0 ]; do
    case "$1" in
      --keep) keep=${2:?--keep needs a number}; shift ;;
      --baseurl) baseurl=${2:?--baseurl needs a URL}; shift ;;
      -*) usage ;;
      *) break ;;
    esac
    shift
  done
  [ $# -eq 2 ] || usage
  local src=$1 out=$2 arch f v
  mkdir -p "$out"
  for arch in x86_64 aarch64; do
    # Newest first by version (sort -V on the file names).
    mapfile -t files < <(find "$src" -maxdepth 1 -name "kodare-*-1.$arch.rpm" -printf '%f\n' | sort -rV | head -n "$keep")
    [ ${#files[@]} -gt 0 ] || continue
    mkdir -p "$tmp/repo/$arch"
    for f in "${files[@]}"; do
      v=${f#kodare-}
      v=${v%-1."$arch".rpm}
      rpmkeys --dbpath "$tmp/rpmdb" -K "$src/$f" | grep -q 'signatures OK$' || { echo "$f is not signed with $key" >&2; exit 1; }
      mkdir -p "$tmp/repo/$arch/v$v"
      ln "$src/$f" "$tmp/repo/$arch/v$v/$f" 2>/dev/null || cp "$src/$f" "$tmp/repo/$arch/v$v/$f"
    done
    # gzip rather than createrepo_c 1.x's default zstd, and no SQLite databases: readable by every
    # dnf/yum.
    createrepo_c --quiet --no-database --general-compress-type=gz --baseurl "$baseurl" "$tmp/repo/$arch"
    gpg --batch --yes --local-user "$key" "${extra[@]}" --armor --detach-sign --output "$tmp/repo/$arch/repodata/repomd.xml.asc" \
      "$tmp/repo/$arch/repodata/repomd.xml"
    rm -rf "${out:?}/$arch"
    mkdir -p "$out/$arch"
    cp -r "$tmp/repo/$arch/repodata" "$out/$arch/"
    echo "  $arch: ${files[*]}"
  done
  cp "$tmp/kodare.gpg" "$out/kodare.gpg"
  cat >"$out/kodare.repo" <<'EOF'
# Kodare's dnf repository (https://kodare.app). Add it with
#   sudo dnf config-manager addrepo --from-repofile=https://kodare.app/rpm/kodare.repo   (dnf5, Fedora 41+)
#   sudo dnf config-manager --add-repo https://kodare.app/rpm/kodare.repo                (dnf4)
# then: sudo dnf install kodare
# The metadata and the packages are signed with "Kodare packages <info@kodare.app>"; the packages themselves are
# downloaded from the project's GitHub releases.
[kodare]
name=Kodare
baseurl=https://kodare.app/rpm/$basearch
type=rpm-md
enabled=1
gpgcheck=1
repo_gpgcheck=1
gpgkey=https://kodare.app/rpm/kodare.gpg
skip_if_unavailable=True
metadata_expire=6h
EOF
}

cmd=${1:-}
[ $# -gt 0 ] && shift
case "$cmd" in
  sign) [ $# -gt 0 ] || usage; sign "$@" ;;
  metadata) metadata "$@" ;;
  *) usage ;;
esac
