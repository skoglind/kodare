#!/usr/bin/env bash
# Builds Kodare on your own Mac and says whether it is sealed and starts, for the system's bash 3.2:
#
#   build/macos-try.sh [--tests]
#
# --tests also runs the Rust tests (some minutes more). It installs nothing, and Kodare starts with settings of its own in
# a temporary folder, so your own Kodare and its settings are left alone (macos-smoke.sh, for CI, replaces them).
# The report is printed, saved beside the build and put on the clipboard, with your home folder as ~.
# Exits 1 when a step failed, 2 when a tool is missing.
set -uo pipefail

cd "$(cd "$(dirname "$0")/.." && pwd)" || exit 1
tests=0
case "${1:-}" in
  "") ;;
  --tests) tests=1 ;;
  *) echo "usage: build/macos-try.sh [--tests]" >&2; exit 2 ;;
esac
[ "$(uname -s)" = Darwin ] || { echo "build/macos-try.sh runs on a Mac only" >&2; exit 2; }

missing=0
need() { # <tool> <how to get it>
  command -v "$1" >/dev/null 2>&1 || { echo "Missing: $1. Install it with: $2" >&2; missing=1; }
}
xcode-select -p >/dev/null 2>&1 || { echo "Missing: Apple's command line tools. Install them with: xcode-select --install" >&2; missing=1; }
need cargo "the command on https://rustup.rs"
need npm "the installer on https://nodejs.org"
[ "$missing" = 0 ] || exit 2
if pgrep -x kodare >/dev/null 2>&1; then
  echo "Kodare is running: quit it first, or the new one hands over to it and ends" >&2
  exit 2
fi

out="$PWD/src-tauri/target/macos-try"
rm -rf "$out"
mkdir -p "$out/own"
report="$out/report.txt"
failed=0
say() { echo "$*" | sed "s|$HOME|~|g" | tee -a "$report"; }
# Its output goes to a log; of a step that failed the end is in the report.
step() { # <name> <command>...
  local name=$1
  shift
  echo "... $name"
  if "$@" >"$out/step.log" 2>&1; then
    say "ok      $name"
  else
    say "FAILED  $name"
    say "$(tail -25 "$out/step.log")"
    failed=1
    return 1
  fi
}
finish() {
  say "$([ "$failed" = 0 ] && echo "All steps passed" || echo "Something failed")"
  pbcopy <"$report" 2>/dev/null && echo "The report is on the clipboard: paste it to Claude."
  exit "$failed"
}

say "Kodare $(build/version.sh display) ($(git log -1 --format=%h)), macOS $(sw_vers -productVersion), $(uname -m), $(cargo --version), node $(node --version)"
step "packages" npm ci --ignore-scripts || finish
step "frontend" npm run build || finish
[ "$tests" = 0 ] || step "Rust tests" cargo test --manifest-path src-tauri/Cargo.toml --workspace --no-fail-fast
step "app and .dmg" build/release-macos.sh --out "$out/assets" || finish
app=$(ls -d src-tauri/target/*/release/bundle/macos/Kodare.app | head -1)
step "sealed: the app, and the one in the .dmg and the .zip" build/macos-verify.sh "$app" "$out/assets"

starts() {
  XDG_CONFIG_HOME="$out/own/config" XDG_STATE_HOME="$out/own/state" "$app/Contents/MacOS/kodare" &
  local pid=$!
  sleep "${KODARE_TRY_SECONDS:-20}"
  kill "$pid" 2>/dev/null || { wait "$pid"; echo "Kodare ended by itself: $?"; return 1; }
  wait "$pid" 2>/dev/null
  return 0
}
step "starts, and still runs after a while" starts

# As a browser marks a download: only then does macOS ask, or call the app damaged.
dmg=$(ls "$out/assets"/kodare-macos-*.dmg | head -1)
xattr -w com.apple.quarantine "0081;$(printf %x "$(date +%s)");Safari;" "$dmg"
say "        what macOS says of the app (\"rejected\" is right without a paid signature): $(spctl --assess --type execute -vv "$app" 2>&1 | tr '\n' ' ')"
echo
echo "One thing is left to do by hand, as somebody who downloads Kodare does:"
echo "  1. open \"$dmg\""
echo "  2. drag Kodare to the desktop and open it there"
echo "  3. see what macOS says: \"could not verify\" is right (System Settings > Privacy & Security > Open Anyway"
echo "     then starts it); \"damaged\" is the fault that was to be mended"
echo
finish
