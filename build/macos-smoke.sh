#!/usr/bin/env bash
# Starts a built Kodare.app on a Mac and reports what came up (TASK-000023, TASK-000024), for the system's bash 3.2:
#
#   build/macos-smoke.sh <Kodare.app> <out dir> [project folder] [seconds, default 45]
#
# The macOS workflow's rehearse job runs it on the runner's desktop session — once for the app as Homebrew installed it
# and once for the app signed with the hardened runtime (build/macos-sign.sh --rehearse). No WebDriver exists for
# WKWebView, so it checks from outside, with the project trusted first so its terminals start: Kodare still runs after
# <seconds>, its terminals' shells run as its children (and Claude Code in the Claude terminal, when `claude` is on the
# PATH), and it leaves in <out dir> a screenshot (screen.png), the process tree (processes.txt), the app's signature
# (codesign.txt), its output and its log.
# Exits 1 when Kodare ended early or started no shell.
set -euo pipefail

app=${1:?usage: build/macos-smoke.sh <Kodare.app> <out dir> [project folder] [seconds]}
out=${2:?usage: build/macos-smoke.sh <Kodare.app> <out dir> [project folder] [seconds]}
project=${3:-}
seconds=${4:-45}
bin="$app/Contents/MacOS/kodare"
[ -x "$bin" ] || { echo "no $bin" >&2; exit 2; }
mkdir -p "$out"
log="$HOME/.local/state/kodare/kodare.log"

# Kodare's own trust record for the project, as its "Trust and start" writes it (project-trust.json: the project's UUID
# at its canonical root), so the terminals start: an untrusted project shows the gate instead. The UUID is the
# project's .kodare/project.json, written here when missing (a fresh checkout).
trust() { # <project folder>
  local root id cfg
  root=$(cd "$1" && pwd -P)
  mkdir -p "$root/.kodare"
  if [ ! -f "$root/.kodare/project.json" ]; then
    printf '{"version":1,"projectId":"%s"}\n' "$(uuidgen | tr 'A-Z' 'a-z')" >"$root/.kodare/project.json"
  fi
  id=$(sed -n 's/.*"projectId": *"\([0-9a-f-]*\)".*/\1/p' "$root/.kodare/project.json" | head -1)
  cfg="${XDG_CONFIG_HOME:-$HOME/.config}/kodare"
  mkdir -p "$cfg"
  printf '{"version":1,"projects":[{"projectId":"%s","root":"%s"}]}\n' "$id" "$root" >"$cfg/project-trust.json"
  echo "Trusted $root ($id)"
}
[ -n "$project" ] && trust "$project"

codesign -dvv "$app" >"$out/codesign.txt" 2>&1 || echo "(not signed)" >>"$out/codesign.txt"
"$bin" --version | tee "$out/version.txt"

echo "Starting $bin ${project:+"$project"} for $seconds s"
if [ -n "$project" ]; then
  "$bin" "$project" >"$out/stdout.txt" 2>"$out/stderr.txt" &
else
  "$bin" >"$out/stdout.txt" 2>"$out/stderr.txt" &
fi
pid=$!
sleep "$seconds"

status=0
if kill -0 "$pid" 2>/dev/null; then
  echo "Kodare (pid $pid) still runs after $seconds s"
else
  echo "::error::Kodare ended within $seconds s"
  status=1
fi

screencapture -x "$out/screen.png" || echo "::warning::no screenshot (screencapture failed)"

# Kodare and everything it started (pid, ppid, command), from one snapshot of the process table.
ps -axo pid=,ppid=,command= | awk -v root="$pid" '
  { cmd = $0; sub(/^ *[0-9]+ +[0-9]+ +/, "", cmd); parent[$1] = $2; line[$1] = cmd; order[NR] = $1 }
  END {
    keep[root] = 1
    do { added = 0
      for (i = 1; i <= NR; i++) { p = order[i]; if (!(p in keep) && (parent[p] in keep)) { keep[p] = 1; added = 1 } }
    } while (added)
    for (i = 1; i <= NR; i++) { p = order[i]; if (p in keep) printf "%s %s %s\n", p, parent[p], line[p] }
  }' >"$out/processes.txt"
cat "$out/processes.txt"

shells=$(awk '{ c = $3; sub(/.*\//, "", c); sub(/^-/, "", c) } c ~ /^(zsh|bash|sh|fish)$/' "$out/processes.txt" | wc -l | tr -d ' ')
echo "Shells under Kodare: $shells"
if [ "$shells" -lt 1 ]; then
  echo "::error::Kodare started no terminal shell"
  status=1
fi
if command -v claude >/dev/null 2>&1; then
  if grep -q 'claude' <(awk '{ $1 = ""; $2 = ""; print }' "$out/processes.txt"); then
    echo "Claude Code runs under Kodare"
  else
    echo "::warning::claude is on the PATH but does not run under Kodare"
  fi
fi

kill "$pid" 2>/dev/null || true
for _ in 1 2 3 4 5 6 7 8 9 10; do
  kill -0 "$pid" 2>/dev/null || break
  sleep 1
done
kill -9 "$pid" 2>/dev/null || true
wait "$pid" 2>/dev/null || true
[ -f "$log" ] && cp "$log" "$out/kodare.log"
exit "$status"
