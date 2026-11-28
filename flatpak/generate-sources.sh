#!/usr/bin/env bash
# Writes the offline sources the Flatpak build needs (T-PUB-07): flatpak/generated/cargo-sources.json from
# src-tauri/Cargo.lock and flatpak/generated/node-sources.json from package-lock.json, with flatpak-builder-tools at
# a pinned commit. Run it again whenever a lock file changes. Needs git and uv (https://docs.astral.sh/uv/; the
# generators' Python dependencies go into uv's own environments, not system-wide).
#
#   flatpak/generate-sources.sh
set -euo pipefail

repo="$(cd "$(dirname "$0")/.." && pwd)"
tools_commit=9d86d336a39b9af38b86f114b6ce5820fe260f91 # flatpak/flatpak-builder-tools master, 2026-11-28
out="$repo/flatpak/generated"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

git -C "$work" init -q tools
git -C "$work/tools" fetch -q --depth 1 https://github.com/flatpak/flatpak-builder-tools.git "$tools_commit"
git -C "$work/tools" checkout -q FETCH_HEAD

mkdir -p "$out"
uv run --no-project --with aiohttp --with PyYAML --with tomlkit -- python3 -I \
  "$work/tools/cargo/flatpak-cargo-generator.py" "$repo/src-tauri/Cargo.lock" -o "$out/cargo-sources.json"
uv tool run --from "$work/tools/node" flatpak-node-generator \
  npm "$repo/package-lock.json" -o "$out/node-sources.json"
echo "wrote $out/cargo-sources.json and $out/node-sources.json"
