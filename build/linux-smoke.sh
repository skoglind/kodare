#!/usr/bin/env bash
# Starts an installed Kodare (a Flatpak, a snap, a package) on a private Xvfb display with a private D-Bus session and
# reports what came up (TASK-000047, TASK-000039; the packages rehearsal workflow):
#
#   build/linux-smoke.sh <out dir> <seconds> <command> [args…]
#
# e.g. `build/linux-smoke.sh out/flatpak 45 flatpak run app.kodare.Kodare "$PWD"`. Needs Xvfb, dbus-run-session,
# xwininfo and xwd (x11-utils, x11-apps) and ImageMagick's convert. After <seconds>: the command must still run; its
# process tree (processes.txt), the terminals' shells (shells.txt: found by TERM_PROGRAM=kodare in their
# environment, so a Flatpak's shells on the host count too; only with a project), the windows (windows.txt), a screenshot (screen.png), the output and
# Kodare's log go to <out dir>. The last argument, when it is a folder, is the project: it is trusted first (below).
# When the command ended early: its exit status and the kernel's last lines (a crash) too. Exits 1 when the command
# ended early, opened no Kodare window, or started no shell.
set -uo pipefail

out=${1:?usage: build/linux-smoke.sh <out dir> <seconds> <command> [args…]}
seconds=${2:?usage: build/linux-smoke.sh <out dir> <seconds> <command> [args…]}
shift 2
[ $# -gt 0 ] || { echo "usage: build/linux-smoke.sh <out dir> <seconds> <command> [args…]" >&2; exit 2; }
mkdir -p "$out"
log="${XDG_STATE_HOME:-$HOME/.local/state}/kodare/kodare.log"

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
project=${*: -1}
project_root=
if [ -d "$project" ]; then
  trust "$project"
  project_root=$(cd "$project" && pwd -P)
fi

display=:97
Xvfb "$display" -screen 0 1600x1000x24 -nolisten tcp >"$out/xvfb.txt" 2>&1 &
xvfb=$!
for _ in $(seq 50); do
  [ -e "/tmp/.X11-unix/X${display#:}" ] && break
  sleep 0.1
done
export DISPLAY=$display

echo "Starting $* for $seconds s"
setsid dbus-run-session -- "$@" >"$out/stdout.txt" 2>"$out/stderr.txt" &
pid=$!
sleep "$seconds"

status=0
if kill -0 "$pid" 2>/dev/null; then
  echo "Still running after $seconds s"
else
  wait "$pid"
  code=$?
  echo "::error::$1 ended within $seconds s (exit status $code$([ "$code" -gt 128 ] && echo ", signal $((code - 128))"))"
  echo "$code" >"$out/exit-status.txt"
  sudo -n dmesg 2>/dev/null | tail -30 >"$out/dmesg.txt" && cat "$out/dmesg.txt"
  status=1
fi

xwininfo -root -tree >"$out/windows.txt" 2>&1
if grep -Eq '"([^"]* — )?Kodare"' "$out/windows.txt"; then
  echo "A Kodare window is open"
else
  echo "::error::no Kodare window"
  status=1
fi
xwd -root -silent | convert xwd:- "$out/screen.png" || echo "::warning::no screenshot"

ps -eo pid=,ppid=,args= | awk -v root="$pid" '
  { cmd = $0; sub(/^ *[0-9]+ +[0-9]+ +/, "", cmd); parent[$1] = $2; line[$1] = cmd; order[NR] = $1 }
  END {
    keep[root] = 1
    do { added = 0
      for (i = 1; i <= NR; i++) { p = order[i]; if (!(p in keep) && (parent[p] in keep)) { keep[p] = 1; added = 1 } }
    } while (added)
    for (i = 1; i <= NR; i++) { p = order[i]; if (p in keep) printf "%s %s %s\n", p, parent[p], line[p] }
  }' >"$out/processes.txt"
cat "$out/processes.txt"
# The terminals' shells by their environment (Kodare starts each with KODARE_PROJECT=<the project's root>), wherever
# they run: a Flatpak's start on the host through flatpak-spawn, outside the tree above.
: >"$out/shells.txt"
while read -r p c; do
  case "$c" in bash | zsh | sh | fish | dash) ;; *) continue ;; esac
  if tr '\0' '\n' <"/proc/$p/environ" 2>/dev/null | grep -qxF "KODARE_PROJECT=$project_root"; then
    echo "$p $(tr '\0' ' ' <"/proc/$p/cmdline" 2>/dev/null)" >>"$out/shells.txt"
  fi
done < <(ps -u "$(id -u)" -o pid=,comm=)
cat "$out/shells.txt"
shells=$(wc -l <"$out/shells.txt")
echo "Kodare's terminal shells: $shells"
if [ -n "$project_root" ] && [ "$shells" -lt 1 ]; then
  echo "::error::Kodare started no terminal shell"
  status=1
fi

# The whole session: setsid made dbus-run-session a process group leader.
kill -TERM -- "-$pid" 2>/dev/null
for _ in $(seq 10); do
  kill -0 "$pid" 2>/dev/null || break
  sleep 1
done
kill -KILL -- "-$pid" 2>/dev/null
wait "$pid" 2>/dev/null
kill "$xvfb" 2>/dev/null
wait "$xvfb" 2>/dev/null
[ -f "$log" ] && cp "$log" "$out/kodare.log"
exit "$status"
