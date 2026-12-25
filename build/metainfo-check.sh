#!/usr/bin/env bash
# Checks the AppStream MetaInfo of the packages:
#
#   build/metainfo-check.sh [--version <v>]
#
# Writes it for this commit's version (build/metainfo.ts; --version for another) into a temporary tree laid out as the
# packages install it, beside the desktop entry as the bundler renders it, and runs `appstreamcli validate --no-net`
# (warnings and errors fail; pedantic notes such as the upper-case letters of the ID do not), `desktop-file-validate`, and
# `appstreamcli validate-tree`, which also checks that the launchable names that entry. Needs node (22.18 or newer),
# appstreamcli (package appstream) and desktop-file-validate (desktop-file-utils).
set -euo pipefail

repo="$(cd "$(dirname "$0")/.." && pwd)"
args=()
case "${1:-}" in
  --version) args=(--version "${2:?--version needs a version}") ;;
  "") ;;
  *) echo "usage: build/metainfo-check.sh [--version <v>]" >&2; exit 2 ;;
esac
for tool in node appstreamcli desktop-file-validate; do
  command -v "$tool" >/dev/null || { echo "metainfo-check: $tool is not installed" >&2; exit 1; }
done

tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
metainfo="$tmp/usr/share/metainfo/app.kodare.Kodare.metainfo.xml"
desktop="$tmp/usr/share/applications/app.kodare.Kodare.desktop"
node "$repo/build/metainfo.ts" "${args[@]}" "$metainfo"

# As the bundler writes it: its handlebars template with tauri.conf.json's values (category
# DeveloperTool is "Development;"), no MimeType.
mkdir -p "$(dirname "$desktop")"
awk '
  /^\{\{#if mime_type\}\}$/ { skip = 1; next }
  skip && /^\{\{\/if\}\}$/ { skip = 0; next }
  skip { next }
  /^\{\{#if comment\}\}$/ || /^\{\{\/if\}\}$/ { next }
  { print }
' "$repo/src-tauri/desktop/kodare.desktop" |
  sed -e 's/{{categories}}/Development;/' -e 's/{{comment}}/Desktop IDE built around Claude Code/' \
    -e 's/{{exec}}/kodare/g' -e 's/{{icon}}/kodare/' -e 's/{{name}}/Kodare/' >"$desktop"
if grep -n '{{' "$desktop"; then
  echo "metainfo-check: the desktop template has a placeholder this script does not fill in" >&2
  exit 1
fi

echo "appstreamcli validate --no-net:"
appstreamcli validate --no-net "$metainfo"
echo "desktop-file-validate app.kodare.Kodare.desktop:"
desktop-file-validate "$desktop"
echo "appstreamcli validate-tree --no-net:"
appstreamcli validate-tree --no-net "$tmp"
echo "metainfo-check: $(grep -c '<release ' "$metainfo") releases, newest $(sed -n 's/.*<release version="\([^"]*\)".*/\1/p' "$metainfo" | head -n 1); valid"
