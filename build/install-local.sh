#!/usr/bin/env bash
# Builds a release Kodare from the working tree and installs it for the current user only (no sudo):
#   ~/.local/opt/kodare/kodare                     the binary (a copy: later builds do not touch a running app)
#   ~/.local/opt/kodare/kodare-statusline          the small statusline hook (D-090)
#   ~/.local/opt/kodare/kodare-decision            the decision CLI (T-DEC-02; Kodare's terminals find it on PATH)
#   ~/.local/opt/kodare/kodare-task                the task CLI (T-TASK-b; found on PATH the same way)
#   ~/.local/share/applications/app.kodare.Kodare.desktop  the application-menu entry (the windows' app id)
#   <desktop>/kodare.desktop                       a desktop launcher (xdg-user-dir DESKTOP)
# Run again to update. `--skip-build` installs the last release build without rebuilding.
# The version is YY.Q.BBBB from git (build/version.sh, T-UI-03, D-153; BBBB counts the commits), passed to the build
# in KODARE_VERSION and as the Tauri config's version; the statusbar shows "v26.4.0307" ("-dirty" with uncommitted
# changes). Nothing is committed.
# The local build uses thin LTO and parallel codegen (minutes instead of half an hour on x86_64); the RPM build keeps
# the full release profile (Cargo.toml). Override with CARGO_PROFILE_RELEASE_LTO / _CODEGEN_UNITS.
# Remove with: rm -r ~/.local/opt/kodare ~/.local/share/applications/app.kodare.Kodare.desktop "$(xdg-user-dir DESKTOP)/kodare.desktop"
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
    CARGO_TARGET_DIR="$target" npm run tauri build -- --no-bundle --config "{\"version\":\"$version\"}")
  # The small statusline hook binary (D-090), the decision CLI (T-DEC-02) and the task CLI (T-TASK-b), installed next
  # to Kodare.
  (cd "$repo/src-tauri" && KODARE_VERSION="$version" CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-2}" CARGO_TARGET_DIR="$target" \
    cargo build --release -p kodare -p kodare-decision -p kodare-task --bin kodare-statusline --bin kodare-decision \
      --bin kodare-task)
fi

bin="$target/release/kodare"
hook="$target/release/kodare-statusline"
decision="$target/release/kodare-decision"
task="$target/release/kodare-task"
[[ -x "$bin" ]] || { echo "no release build at $bin" >&2; exit 1; }
[[ -x "$hook" ]] || { echo "no release build at $hook" >&2; exit 1; }
[[ -x "$decision" ]] || { echo "no release build at $decision" >&2; exit 1; }
[[ -x "$task" ]] || { echo "no release build at $task" >&2; exit 1; }

mkdir -p "$dest" "$apps" "$desktop"
# Copy to a temporary name and rename, so a running Kodare keeps its own file.
install -m 755 "$bin" "$dest/kodare.new" && mv -f "$dest/kodare.new" "$dest/kodare"
install -m 755 "$hook" "$dest/kodare-statusline.new" && mv -f "$dest/kodare-statusline.new" "$dest/kodare-statusline"
install -m 755 "$decision" "$dest/kodare-decision.new" && mv -f "$dest/kodare-decision.new" "$dest/kodare-decision"
install -m 755 "$task" "$dest/kodare-task.new" && mv -f "$dest/kodare-task.new" "$dest/kodare-task"
# The man pages (TASK-000095): `man kodare-task` finds ~/.local/share/man when ~/.local/bin is on PATH.
mkdir -p "${XDG_DATA_HOME:-$HOME/.local/share}/man/man1"
install -m 644 "$repo"/src-tauri/man/*.1 "${XDG_DATA_HOME:-$HOME/.local/share}/man/man1/"
install -m 644 "$repo/src-tauri/icons/128x128@2x.png" "$dest/kodare.png"
# The version of the checkout (with --skip-build: not necessarily that of the binary reinstalled).
printf '%s\n' "$("$repo/build/version.sh" display) ($(git -C "$repo" describe --always --dirty --tags 2>/dev/null ||
  echo unknown))" > "$dest/VERSION"

# The menu entry is named after the windows' app id (src-tauri/src/identity.rs, TASK-000043, TASK-000125): KWin finds
# the title bar's icon by the file name, docks and taskbars match the windows by StartupWMClass. An earlier install's
# kodare.desktop is removed (a launcher pinned from it is to be pinned again); the desktop launcher keeps its name.
entry="[Desktop Entry]
Type=Application
Name=Kodare
Comment=Project-based IDE around Claude Code
Exec=$dest/kodare %F
Icon=$dest/kodare.png
Terminal=false
Categories=Development;IDE;
StartupNotify=true
StartupWMClass=app.kodare.Kodare
Actions=decisions;tasks;

[Desktop Action decisions]
Name=Decision Inbox
Exec=$dest/kodare --decisions

[Desktop Action tasks]
Name=Tasks
Exec=$dest/kodare --tasks"
printf '%s\n' "$entry" > "$apps/app.kodare.Kodare.desktop"
if [[ -f "$apps/kodare.desktop" ]] && grep -qF "Exec=$dest/kodare" "$apps/kodare.desktop"; then
  rm -f "$apps/kodare.desktop"
fi
printf '%s\n' "$entry" > "$desktop/kodare.desktop"
chmod 755 "$desktop/kodare.desktop"
# GNOME: mark the desktop launcher as trusted so it starts on double-click (ignored elsewhere).
gio set "$desktop/kodare.desktop" metadata::trusted true 2>/dev/null || true
update-desktop-database "$apps" 2>/dev/null || true

echo "Installed Kodare $(cat "$dest/VERSION") to $dest"
