#!/usr/bin/env bash
# Writes the man pages of Kodare's five commands into src-tauri/man/<command>.1 from each command's own --help. The pages
# are committed. A test (man_page) fails when the --help of kodare-task or kodare-decision changed and this was not run
# again; nothing checks the other three.
#
#   build/man.sh            # builds the debug binaries (cargo -j 4) and writes the pages
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
cd "$repo/src-tauri"
cargo build -q -j 4 -p kodare --bin kodare --bin kodare-statusline --bin kodare-service \
  -p kodare-decision --bin kodare-decision -p kodare-task --bin kodare-task

# <command>|<what it is, for NAME>
pages='kodare|a desktop IDE built around Claude Code
kodare-decision|the agent'"'"'s side of Kodare'"'"'s decision protocol
kodare-task|the agent'"'"'s side of a project'"'"'s task list in Kodare
kodare-statusline|Kodare'"'"'s statusline and hook helper for the agents it starts
kodare-service|the process that holds Kodare'"'"'s terminals when it is turned on'
all=$(cut -d'|' -f1 <<<"$pages")

# In a no-fill block: backslashes as \e, a leading . or ' guarded with \&, hyphens as \- (ASCII in
# copies).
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
