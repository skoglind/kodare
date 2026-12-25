#!/usr/bin/env bash
# Builds a release Kodare from the working tree and installs it for the current user only (no sudo):
#   ~/.local/opt/kodare/kodare                     the binary (a copy: later builds do not touch a running app)
#   ~/.local/opt/kodare/kodare-statusline          the small statusline hook
#   ~/.local/opt/kodare/kodare-service             the terminals' service
#   ~/.local/opt/kodare/kodare-decision            the decision CLI (Kodare's terminals find it on PATH)
#   ~/.local/opt/kodare/kodare-task                the task CLI (found on PATH the same way)
#   ~/.local/share/applications/app.kodare.Kodare.desktop  the application-menu entry (the windows' app id)
#   <desktop>/kodare.desktop                       a desktop launcher (xdg-user-dir DESKTOP)
# Run again to update. `--skip-build` installs the last release build without rebuilding.
# The version is from git (build/version.sh); the statusbar shows "v26.4.0307" ("-dirty" with uncommitted changes).
# Nothing is committed.
# The local build uses thin LTO and parallel codegen (minutes instead of half an hour on x86_64); the RPM build keeps
# the full release profile (Cargo.toml). Override with CARGO_PROFILE_RELEASE_LTO / _CODEGEN_UNITS.
# Remove with: rm -r ~/.local/opt/kodare ~/.local/share/applications/app.kodare.Kodare.desktop \
#   ~/.local/share/man/man1/kodare{,-*}.1 "$(xdg-user-dir DESKTOP)/kodare.desktop"
set -euo pipefail

repo="$(cd "$(dirname "$0")/.." && pwd)"
target="$repo/src-tauri/target/view"
dest="$HOME/.local/opt/kodare"
apps="$HOME/.local/share/applications"
desktop="$(xdg-user-dir DESKTOP 2>/dev/null || echo "$HOME/Desktop")"

if [[ "${1:-}" != "--skip-build" ]]; then
  version=$("$repo/build/version.sh")
  (cd "$repo" && KODARE_VERSION="$version" CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-2}" \
    CARGO_PROFILE_RELEASE_LTO="${CARGO_PROFILE_RELEASE_LTO:-thin}" \
    CARGO_PROFILE_RELEASE_CODEGEN_UNITS="${CARGO_PROFILE_RELEASE_CODEGEN_UNITS:-16}" \
    CARGO_TARGET_DIR="$target" npm run tauri build -- --no-bundle --config "{\"version\":\"$version\"}" -- --locked)
  (cd "$repo/src-tauri" && KODARE_VERSION="$version" CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-2}" CARGO_TARGET_DIR="$target" \
    cargo build --release --locked -p kodare -p kodare-decision -p kodare-task --bin kodare-statusline --bin kodare-service \
      --bin kodare-decision --bin kodare-task)
fi

bin="$target/release/kodare"
hook="$target/release/kodare-statusline"
service="$target/release/kodare-service"
decision="$target/release/kodare-decision"
task="$target/release/kodare-task"
[[ -x "$bin" ]] || { echo "no release build at $bin" >&2; exit 1; }
[[ -x "$hook" ]] || { echo "no release build at $hook" >&2; exit 1; }
[[ -x "$service" ]] || { echo "no release build at $service" >&2; exit 1; }
[[ -x "$decision" ]] || { echo "no release build at $decision" >&2; exit 1; }
[[ -x "$task" ]] || { echo "no release build at $task" >&2; exit 1; }

mkdir -p "$dest" "$apps" "$desktop"
# Rename, so a running Kodare keeps its own file.
install -m 755 "$bin" "$dest/kodare.new" && mv -f "$dest/kodare.new" "$dest/kodare"
install -m 755 "$hook" "$dest/kodare-statusline.new" && mv -f "$dest/kodare-statusline.new" "$dest/kodare-statusline"
install -m 755 "$service" "$dest/kodare-service.new" && mv -f "$dest/kodare-service.new" "$dest/kodare-service"
install -m 755 "$decision" "$dest/kodare-decision.new" && mv -f "$dest/kodare-decision.new" "$dest/kodare-decision"
install -m 755 "$task" "$dest/kodare-task.new" && mv -f "$dest/kodare-task.new" "$dest/kodare-task"
# `man kodare-task` finds ~/.local/share/man when ~/.local/bin is on PATH.
mkdir -p "${XDG_DATA_HOME:-$HOME/.local/share}/man/man1"
install -m 644 "$repo"/src-tauri/man/*.1 "${XDG_DATA_HOME:-$HOME/.local/share}/man/man1/"
install -m 644 "$repo/src-tauri/icons/128x128@2x.png" "$dest/kodare.png"
# The version is the installed program's own; the commit is the checkout's, with --skip-build maybe a later one.
printf '%s\n' "$("$dest/kodare" --version </dev/null | cut -d' ' -f2) ($(git -C "$repo" describe --always --dirty --tags 2>/dev/null ||
  echo unknown))" > "$dest/VERSION"

# Named after the windows' app id: KWin finds the title bar's icon by the file name. An earlier
# install's kodare.desktop is removed. The packages' template, filled in as Tauri's bundler does.
entry=$(sed -e '/^#/d' -e '/{{#if mime_type}}/,/{{\/if}}/d' -e '/{{[#/]/d' \
  -e 's|{{categories}}|Development;IDE;|' -e 's|{{comment}}|Project-based IDE around Claude Code|' \
  -e "s|{{exec}}|$dest/kodare|" -e "s|{{icon}}|$dest/kodare.png|" -e 's|{{name}}|Kodare|' \
  "$repo/src-tauri/desktop/kodare.desktop")
printf '%s\n' "$entry" > "$apps/app.kodare.Kodare.desktop"
if [[ -f "$apps/kodare.desktop" ]] && grep -qF "Exec=$dest/kodare" "$apps/kodare.desktop"; then
  rm -f "$apps/kodare.desktop"
fi
printf '%s\n' "$entry" > "$desktop/kodare.desktop"
chmod 755 "$desktop/kodare.desktop"
# GNOME: trusted, so the desktop launcher starts on double-click (ignored elsewhere).
gio set "$desktop/kodare.desktop" metadata::trusted true 2>/dev/null || true
update-desktop-database "$apps" 2>/dev/null || true

echo "Installed Kodare $(cat "$dest/VERSION") to $dest"
