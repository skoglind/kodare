#!/usr/bin/env bash
# The release signing key in the release workflow (T-INV-26, SEC-05, SEC-06, DEC-000013):
#
#   build/signing-key.sh import
#   build/signing-key.sh sign-sums <SHA256SUMS>
#
# import     Imports RPM_GPG_PRIVATE_KEY (ASCII-armoured; since DEC-000013 the signing subkey only, exported with
#            `gpg --export-secret-subkeys <subkey>!`, optionally after the full public key) into the job's GnuPG home
#            and checks that it belongs to the release key: exactly one key, whose primary fingerprint is
#            RELEASE_SIGNER_FINGERPRINT (the one the README and SECURITY.md publish). A warning when the secret still
#            holds the primary key's secret part (the subkey is not set up yet). Writes RPM_GPG_PASSPHRASE to a file
#            in RUNNER_TEMP and hands RPM_SIGN_KEY and RPM_SIGN_PASSPHRASE_FILE to the job's later steps through
#            GITHUB_ENV, for build/rpm-repo.sh, build/apt-repo.sh and sign-sums. gpg signs with the newest signing
#            subkey whose secret it has, so RPM_SIGN_KEY stays the primary fingerprint either way.
# sign-sums  Writes <SHA256SUMS>.asc, a detached ASCII-armoured signature (SHA512) of the checksum file, and checks
#            it with gpgv against a keyring of only the release key's public part, as a user does (README).
#
# The primary key stays offline with the maintainer, who replaces or revokes the subkey; SECURITY.md ("Release
# signing") says how a key change is announced and what users do then.
set -euo pipefail

usage() {
  sed -n '4,5p' "$0" | sed 's/^# *//' >&2
  exit 2
}

import_key() {
  local expected=${RELEASE_SIGNER_FINGERPRINT:?RELEASE_SIGNER_FINGERPRINT must name the release key}
  : "${RUNNER_TEMP:?RUNNER_TEMP must name a private temporary directory}" "${GITHUB_ENV:?GITHUB_ENV must be set}"
  [ -n "${RPM_GPG_PRIVATE_KEY:-}" ] || { echo "::error::The secret RPM_GPG_PRIVATE_KEY is not set"; exit 1; }
  umask 077
  printf '%s\n' "$RPM_GPG_PRIVATE_KEY" | gpg --batch --quiet --import
  # One line per secret key: its primary fingerprint and whether the primary's secret part is here ("#": a stub).
  local keys
  keys=$(gpg --batch --with-colons --list-secret-keys |
    awk -F: '$1 == "sec" { stub = ($15 == "#"); want = 1; next }
             $1 == "fpr" && want { print $10, (stub ? "subkey-only" : "primary"); want = 0 }')
  [ "$(printf '%s\n' "$keys" | grep -c .)" = 1 ] ||
    { echo "::error::RPM_GPG_PRIVATE_KEY must hold exactly one key (found: ${keys:-none})"; exit 1; }
  local fpr=${keys%% *} kind=${keys##* }
  [ "$fpr" = "$expected" ] ||
    { echo "::error::RPM_GPG_PRIVATE_KEY is key $fpr, not the release key $expected"; exit 1; }
  if [ "$kind" = primary ]; then
    echo "::warning::RPM_GPG_PRIVATE_KEY holds the release key's primary secret key; give CI the signing subkey only (DEC-000013)"
  fi
  printf '%s' "${RPM_GPG_PASSPHRASE:-}" >"$RUNNER_TEMP/rpm-passphrase"
  echo "RPM_SIGN_KEY=$fpr" >>"$GITHUB_ENV"
  echo "RPM_SIGN_PASSPHRASE_FILE=$RUNNER_TEMP/rpm-passphrase" >>"$GITHUB_ENV"
  echo "Release key $fpr imported ($kind)"
}

sign_sums() {
  [ $# -eq 1 ] || usage
  local sums=$1 key=${RPM_SIGN_KEY:?RPM_SIGN_KEY must name the signing key}
  local expected=${RELEASE_SIGNER_FINGERPRINT:?RELEASE_SIGNER_FINGERPRINT must name the release key}
  [ -s "$sums" ] || { echo "$sums is missing or empty" >&2; exit 1; }
  local extra=()
  if [ -n "${RPM_SIGN_PASSPHRASE_FILE:-}" ]; then
    extra=(--pinentry-mode loopback --passphrase-file "$RPM_SIGN_PASSPHRASE_FILE")
  fi
  gpg --batch --yes --local-user "$key" "${extra[@]}" --digest-algo SHA512 --armor --detach-sign \
    --output "$sums.asc" "$sums"
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  gpg --batch --export "$expected" >"$tmp/release-key.gpg"
  [ -s "$tmp/release-key.gpg" ] || { echo "no public key for $expected" >&2; exit 1; }
  # gpgv exits 0 for a signature by a revoked or expired (sub)key too (apt reads its status lines): require GOODSIG,
  # which gpgv writes only for a good signature by a valid key, and the release key as the primary in VALIDSIG.
  local status primary
  status=$(gpgv --status-fd 1 --keyring "$tmp/release-key.gpg" "$sums.asc" "$sums" 2>/dev/null) ||
    { echo "$sums.asc: signature check failed" >&2; exit 1; }
  primary=$(awk '$2 == "VALIDSIG" { print $NF }' <<<"$status")
  if ! grep -q '^\[GNUPG:\] GOODSIG ' <<<"$status" || [ "$primary" != "$expected" ]; then
    echo "$sums.asc: not a good signature by a valid subkey of $expected:" >&2
    printf '%s\n' "$status" >&2
    exit 1
  fi
  echo "  signed $(basename "$sums") ($(basename "$sums").asc, $(awk '$2 == "VALIDSIG" { print $3 }' <<<"$status"))"
}

cmd=${1:-}
[ $# -gt 0 ] && shift
case "$cmd" in
  import) [ $# -eq 0 ] || usage; import_key ;;
  sign-sums) sign_sums "$@" ;;
  *) usage ;;
esac
