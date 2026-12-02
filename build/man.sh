#!/usr/bin/env bash
# Writes the man pages of Kodare's four commands (TASK-000095) into src-tauri/man/<command>.1 from each command's own
# --help, so `man kodare-task` says what `kodare-task --help` says. The packages install them (tauri.conf.json, RPM
# and .deb: /usr/share/man/man1); build/install-local.sh copies them to ~/.local/share/man/man1. The pages are
# committed; a test in each crate (tests/man_page.rs) fails when a --help changed and this was not run again.
#
#   build/man.sh            # builds the debug binaries (cargo -j 4) and writes the pages
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
cd "$repo/src-tauri"
cargo build -q -j 4 -p kodare --bin kodare --bin kodare-statusline -p kodare-decision -p kodare-task

# <command>|<what it is, for NAME>
pages='kodare|a Linux IDE built around Claude Code
kodare-decision|Claude Code'"'"'s side of Kodare'"'"'s decision protocol
kodare-task|Claude Code'"'"'s side of a project'"'"'s task list in Kodare
kodare-statusline|Kodare'"'"'s statusline and hook helper for Claude Code'
all=$(cut -d'|' -f1 <<<"$pages")

# roff in a no-fill block: backslashes as \e, a leading . or ' guarded with \&, hyphens as \- (ASCII in copies).
roff() { sed -e 's/\\/\\e/g' -e 's/-/\\-/g' -e "s/^\([.']\)/\\\\\&\1/"; }

while IFS='|' read -r cmd what; do
  help=$("target/debug/$cmd" --help)
  {
    printf '.TH %s 1 "" "Kodare" "User Commands"\n' "$(tr a-z A-Z <<<"$cmd" | sed 's/-/\\-/g')"
    printf '.SH NAME\n%s \\- %s\n' "$(sed 's/-/\\-/g' <<<"$cmd")" "$what"
    printf '.SH SYNOPSIS\n.nf\n%s\n.fi\n' "$(head -1 <<<"$help" | sed 's/^usage: //' | roff)"
    printf '.SH DESCRIPTION\nThe text of \\fB%s \\-\\-help\\fR:\n.PP\n.nf\n' "$(sed 's/-/\\-/g' <<<"$cmd")"
    roff <<<"$help"
    printf '.fi\n.SH SEE ALSO\n'
    grep -vx "$cmd" <<<"$all" | sed 's/-/\\-/g; s/$/(1)/' | paste -sd ',' | sed 's/,/, /g'
    printf '.PP\nThe manual: https://kodare.app/manual\n'
  } >"man/$cmd.1"
  echo "man/$cmd.1"
done <<<"$pages"
