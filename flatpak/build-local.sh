#!/usr/bin/env bash
# A local test build of the Flatpak from this working tree (T-PUB-07a), not from a release tag: the release manifest
# (app.kodare.Kodare.yml) with its git source replaced by this folder and the version pinned from this checkout. The
# release manifest itself is not changed. Run flatpak/generate-sources.sh first (the offline sources).
#
#   flatpak/build-local.sh [--install] [--repo DIR] [--jobs N]
#
# Needs org.flatpak.Builder, org.gnome.Sdk//51, org.freedesktop.Sdk.Extension.rust-stable//26.08 and
# org.freedesktop.Sdk.Extension.node22//26.08 (see the manifest's header). Honours FLATPAK_USER_DIR: a separate
# installation is made visible to the Builder's sandbox. Writes flatpak/generated/app.kodare.Kodare.local.yml and builds
# in .flatpak-builder/ (both ignored by Git); --repo exports to an OSTree repository (for flatpak-builder-lint repo),
# --install installs into the user installation.
set -euo pipefail

repo="$(cd "$(dirname "$0")/.." && pwd)"
gen="$repo/flatpak/generated"
install=()
export_repo=()
jobs="${CARGO_BUILD_JOBS:-4}"
while [ $# -gt 0 ]; do
  case "$1" in
    --install) install=(--install) ;;
    --repo) export_repo=(--repo="$2"); shift ;;
    --jobs) jobs="$2"; shift ;;
    *) echo "usage: flatpak/build-local.sh [--install] [--repo DIR] [--jobs N]" >&2; exit 2 ;;
  esac
  shift
done
for f in cargo-sources.json node-sources.json; do
  [ -f "$gen/$f" ] || { echo "missing $gen/$f: run flatpak/generate-sources.sh" >&2; exit 1; }
done
version="$("$repo/build/version.sh")"

# The git source (three lines: type, url, tag) becomes this folder, without what is built or installed here; the version
# comes as build/version-pin (build/version.sh reads it: no history in a copied folder); cargo gets a job limit.
awk -v repo="$repo" -v version="$version" -v jobs="$jobs" '
  /^      - type: git$/ {
    print "      - type: dir"
    print "        path: " repo
    print "        skip: [node_modules, dist, src-tauri/target, src-tauri/gen, .flatpak-builder, flatpak/generated, e2e/.tmp, .git, .kodare/build]"
    print "      - type: inline"
    print "        dest: build"
    print "        dest-filename: version-pin"
    print "        contents: \"" version "\\n\""
    skip = 2; next
  }
  skip > 0 { skip--; next }
  /^      - generated\// { sub(/generated\//, ""); print; next }
  /^    XDG_CACHE_HOME:/ { print; print "    CARGO_BUILD_JOBS: \"" jobs "\""; next }
  { print }
' "$repo/flatpak/app.kodare.Kodare.yml" >"$gen/app.kodare.Kodare.local.yml"
grep -q 'type: dir' "$gen/app.kodare.Kodare.local.yml" || { echo "the manifest's git source was not found" >&2; exit 1; }

# No document portal: the build needs none, and a shell outside the desktop session (an agent, SSH) has no
# /run/user/<uid>/doc for bubblewrap to bind.
run=(flatpak run --no-documents-portal --command=flatpak-builder)
if [ -n "${FLATPAK_USER_DIR:-}" ]; then
  run+=(--filesystem="$FLATPAK_USER_DIR")
fi
cd "$repo"
"${run[@]}" org.flatpak.Builder --user --force-clean --disable-rofiles-fuse --state-dir="$repo/.flatpak-builder" \
  "${install[@]}" "${export_repo[@]}" "$repo/.flatpak-builder/build" "$gen/app.kodare.Kodare.local.yml"
