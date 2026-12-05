#!/usr/bin/env bash
# The signing identity for build/macos-sign.sh in a keychain of its own (TASK-000024, PLAT-14), on a Mac:
#
#   build/macos-keychain.sh import   imports APPLE_CERTIFICATE (the "Developer ID Application" certificate and key as
#                                    a base64 .p12) with APPLE_CERTIFICATE_PASSWORD into a new, unlocked keychain on the
#                                    search list, and prints the identity's name (for APPLE_SIGNING_IDENTITY)
#   build/macos-keychain.sh delete   removes that keychain again (the workflow's last step, also after a failure)
#
# The keychain's password is random and never printed; the .p12 is written to a private temporary file and removed.
set -euo pipefail

keychain="$HOME/Library/Keychains/kodare-signing.keychain-db"
case "${1:-}" in
  import)
    : "${APPLE_CERTIFICATE:?APPLE_CERTIFICATE is not set}" "${APPLE_CERTIFICATE_PASSWORD:?APPLE_CERTIFICATE_PASSWORD is not set}"
    password=$(openssl rand -hex 24)
    p12=$(mktemp)
    trap 'rm -f "$p12"' EXIT
    printf '%s' "$APPLE_CERTIFICATE" | base64 --decode >"$p12"
    security create-keychain -p "$password" "$keychain"
    security set-keychain-settings -lut 3600 "$keychain"
    security unlock-keychain -p "$password" "$keychain"
    # -f pkcs12: the temporary file has no .p12 extension to tell `security` the format ("Unknown format in import",
    # seen in the macOS workflow's rehearsal, TASK-000024).
    security import "$p12" -f pkcs12 -k "$keychain" -P "$APPLE_CERTIFICATE_PASSWORD" -T /usr/bin/codesign
    security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k "$password" "$keychain" >/dev/null
    # The new keychain first, then the existing ones.
    # shellcheck disable=SC2046
    security list-keychains -d user -s "$keychain" $(security list-keychains -d user | tr -d '"')
    identity=$(security find-identity -v -p codesigning "$keychain" | sed -n 's/.*"\(Developer ID Application: .*\)"$/\1/p' | head -1)
    [ -n "$identity" ] || { echo "the certificate holds no Developer ID Application identity" >&2; exit 1; }
    echo "$identity"
    ;;
  delete)
    security delete-keychain "$keychain" 2>/dev/null || true
    ;;
  *)
    echo "usage: build/macos-keychain.sh import|delete" >&2
    exit 2
    ;;
esac
