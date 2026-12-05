#!/usr/bin/env bash
# Kodare's own Flatpak repository (TASK-000047, T-PUB-07h): an OSTree repository at https://kodare.app/flatpak/repo/,
# signed with the release key, and the two files users add it with. The release workflow's flatpak-repo job runs it.
#
#   build/flatpak-repo.sh import <repo> <bundle>...
#   build/flatpak-repo.sh files <url> <public-key> <out-dir>
#   build/flatpak-repo.sh check <repo> <public-key> <ref>...
#   build/flatpak-repo.sh local-manifest <manifest> <out>
#
# import  Imports single-file bundles (`flatpak build-bundle`, one per architecture) into the OSTree repository <repo>
#         (archive-z2, created when missing): signs each commit and then the summary with RPM_SIGN_KEY (from
#         build/signing-key.sh import; RPM_SIGN_PASSPHRASE_FILE when the key has a passphrase), regenerates the
#         appstream branch, and prunes the objects no ref needs any more. Each release replaces the last: a bundle's
#         commit has no parent here, so the repository holds the newest release only (no `flatpak update --commit`
#         to an older one; the older .rpm/.deb/AppImage stay on the release pages). No static deltas: their parts can
#         exceed the website's 25 MiB file limit.
# files   Writes <out-dir>/kodare.flatpakrepo (the remote) and <out-dir>/kodare.flatpakref (the app, with the Flathub
#         runtime repository) for the repository at <url>, each with <public-key> (a binary OpenPGP public key, as
#         `gpg --export` writes it) embedded as GPGKey.
# check   Adds <repo> as a remote of a throw-away Flatpak installation with <public-key> as its only trusted key and
#         lists it: fails unless the summary's signature is good and every <ref> (app/app.kodare.Kodare/x86_64/stable)
#         is there with a good commit signature.
# local-manifest  Writes a copy of the manifest <manifest> to <out> (in the same folder) whose source of Kodare
#         itself, the public repository at a tag (`type: git`, url https://github.com/skoglind/kodare.git), is the
#         checkout instead (`type: dir`, path `..`): the release workflow builds the tagged checkout it runs on, whose
#         build/version-pin it has written. Fails unless exactly one such source is found.
set -euo pipefail

APP_ID=app.kodare.Kodare
BRANCH=stable
FLATHUB_REPO=https://dl.flathub.org/repo/flathub.flatpakrepo

usage() {
  sed -n '5,8p' "$0" | sed 's/^# *//' >&2
  exit 2
}

# gpgme (which OSTree signs with) cannot be given a passphrase: one signature with the passphrase through the
# loopback pinentry leaves it in gpg-agent's cache for the commits and the summary that follow.
warm_agent() {
  local key=$1 home=${GNUPGHOME:-$HOME/.gnupg}
  [ -n "${RPM_SIGN_PASSPHRASE_FILE:-}" ] && [ -s "$RPM_SIGN_PASSPHRASE_FILE" ] || return 0
  mkdir -p -m 0700 "$home"
  printf '%s\n' allow-loopback-pinentry 'default-cache-ttl 7200' 'max-cache-ttl 7200' >>"$home/gpg-agent.conf"
  gpgconf --reload gpg-agent 2>/dev/null || true
  printf 'kodare\n' | gpg --batch --yes --quiet --pinentry-mode loopback \
    --passphrase-file "$RPM_SIGN_PASSPHRASE_FILE" --local-user "$key" --sign --output /dev/null
}

import_bundles() {
  [ $# -ge 2 ] || usage
  local repo=$1 key=${RPM_SIGN_KEY:?RPM_SIGN_KEY must name the signing key (build/signing-key.sh import)}
  shift
  local homedir=()
  [ -n "${GNUPGHOME:-}" ] && homedir=(--gpg-homedir="$GNUPGHOME")
  if [ ! -f "$repo/config" ]; then
    ostree init --mode=archive-z2 --repo="$repo"
  fi
  warm_agent "$key"
  local bundle
  for bundle; do
    [ -s "$bundle" ] || { echo "$bundle is missing or empty" >&2; exit 1; }
    flatpak build-import-bundle --no-update-summary --gpg-sign="$key" "${homedir[@]}" "$repo" "$bundle"
  done
  flatpak build-update-repo --gpg-sign="$key" "${homedir[@]}" --prune --prune-depth=0 --title=Kodare \
    --default-branch="$BRANCH" --homepage=https://kodare.app "$repo"
  echo "  $repo: $(find "$repo/refs/heads" -type f | sed "s|^$repo/refs/heads/||" | sort | tr '\n' ' ')"
}

# The key as one base64 line; refuses an armoured key (GPGKey takes the binary form).
key_base64() {
  local file=$1
  [ -s "$file" ] || { echo "$file is missing or empty" >&2; exit 1; }
  if head -c 64 "$file" | grep -q -- '-----BEGIN'; then
    echo "$file is armoured; give the binary key (gpg --export <fingerprint>)" >&2
    exit 1
  fi
  base64 -w0 "$file"
}

write_files() {
  [ $# -eq 3 ] || usage
  local url=$1 key out=$3
  case "$url" in
    https://*/) ;;
    *) echo "the repository URL must be https:// and end with a slash: $url" >&2; exit 1 ;;
  esac
  key=$(key_base64 "$2")
  mkdir -p "$out"
  cat >"$out/kodare.flatpakrepo" <<EOF
[Flatpak Repo]
Title=Kodare
Url=$url
Homepage=https://kodare.app
Comment=Kodare's own Flatpak repository
Description=Kodare, a Linux IDE built around Claude Code. The GNOME runtime comes from Flathub.
GPGKey=$key
EOF
  cat >"$out/kodare.flatpakref" <<EOF
[Flatpak Ref]
Name=$APP_ID
Branch=$BRANCH
Title=Kodare
Url=$url
SuggestRemoteName=kodare
RuntimeRepo=$FLATHUB_REPO
IsRuntime=false
Homepage=https://kodare.app
GPGKey=$key
EOF
  echo "  wrote $out/kodare.flatpakrepo and $out/kodare.flatpakref"
}

check_repo() {
  [ $# -ge 3 ] || usage
  local repo key=$2 ref
  repo=$(cd "$1" && pwd)
  shift 2
  check_tmp=$(mktemp -d)
  local tmp=$check_tmp
  trap 'rm -rf "$check_tmp"' EXIT
  # A Flatpak installation of its own: never the user's or the system's.
  export FLATPAK_USER_DIR="$tmp/flatpak"
  flatpak --user remote-add --gpg-import="$key" check "file://$repo"
  # The summary (and its signature) is read here; then each ref's commit, whatever the architecture.
  flatpak --user remote-ls --all check >/dev/null
  for ref; do
    flatpak --user remote-info check "$ref" >/dev/null ||
      { echo "$ref: missing, or its commit is not signed with the key" >&2; exit 1; }
  done
  echo "  $repo: the summary and ${*} are signed with the given key"
}

local_manifest() {
  [ $# -eq 2 ] || usage
  [ "$(cd "$(dirname "$1")" && pwd)" = "$(cd "$(dirname "$2")" && pwd)" ] ||
    { echo "$2 must be in the same folder as $1 (the source path is relative to it)" >&2; exit 1; }
  # A `- type: git` item followed by Kodare's url becomes `- type: dir` with `path: ..`; the git source's other keys
  # (tag, commit) at the same indentation are dropped. Build output the checkout may hold is skipped.
  awk '
    function keys(indent) { return "^" indent "  [a-z-]+:" }
    pending != "" {
      if ($0 ~ /^[[:space:]]+url: https:\/\/github\.com\/skoglind\/kodare\.git[[:space:]]*$/) {
        indent = pending
        sub(/- type: git.*/, "", indent)
        print indent "- type: dir"
        print indent "  path: .."
        print indent "  skip: [.flatpak-builder, flatpak_app, repo, node_modules, dist, src-tauri/target]"
        skipping = 1
        pending = ""
        found++
        next
      }
      print pending
      pending = ""
    }
    /^[[:space:]]*- type: git[[:space:]]*$/ { pending = $0; skipping = 0; next }
    skipping && $0 ~ keys(indent) { next }
    { skipping = 0; print }
    END { if (pending != "") print pending; exit found == 1 ? 0 : 3 }
  ' "$1" >"$2" || { echo "$1: no single git source of Kodare to replace" >&2; rm -f "$2"; exit 1; }
}

cmd=${1:-}
[ $# -gt 0 ] && shift
case "$cmd" in
  import) import_bundles "$@" ;;
  files) write_files "$@" ;;
  check) check_repo "$@" ;;
  local-manifest) local_manifest "$@" ;;
  *) usage ;;
esac
