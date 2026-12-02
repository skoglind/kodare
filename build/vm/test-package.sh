#!/usr/bin/env bash
# Runs a Kodare package in a test VM (TASK-000091, TASK-000049): the AppImage or the .deb, on a virtual X display
# (Xvfb) with a small project, a fresh configuration (so the setup guide opens), for 30 s; then a screenshot and
# whether WebKit's web process runs sandboxed (in a user namespace of its own, as bubblewrap puts it) — the point of
# checking on Ubuntu 24.04, whose AppArmor restricts unprivileged user namespaces.
#
#   build/vm/test-package.sh <vm> <package.AppImage | package.deb> [<out dir>]
#
# The VM is started if it is not running and left running. The out dir (default ./vm-test-<vm>) gets screenshot.png,
# kodare.log and report.txt.
set -euo pipefail

vm=${1:?usage: test-package.sh <vm> <package> [out dir]}
pkg=${2:?usage: test-package.sh <vm> <package> [out dir]}
out=${3:-vm-test-$vm}
here=$(cd "$(dirname "$0")" && pwd)
[ -f "$pkg" ] || {
  echo "test-package.sh: no such package: $pkg" >&2
  exit 1
}
mkdir -p "$out"

"$here/vm.sh" start "$vm"
case "$pkg" in
  *.AppImage) remote=/tmp/kodare.AppImage kind=appimage ;;
  *.deb) remote=/tmp/kodare.deb kind=deb ;;
  *)
    echo "test-package.sh: an .AppImage or a .deb" >&2
    exit 1
    ;;
esac
"$here/vm.sh" copy "$vm" "$pkg" "$remote"

"$here/vm.sh" ssh "$vm" bash -s -- "$kind" "$remote" <<'REMOTE' | tee "$out/report.txt"
set -u
kind=$1 pkg=$2
echo "== $(. /etc/os-release; echo "$PRETTY_NAME"), kernel $(uname -r)"
echo "kernel.apparmor_restrict_unprivileged_userns = $(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null || echo n/a)"
echo "kernel.unprivileged_userns_clone = $(cat /proc/sys/kernel/unprivileged_userns_clone 2>/dev/null || echo n/a)"
# Exact names only: the test user is called kodare too, and its SSH session must live.
pkill -x kodare 2>/dev/null; pkill -x Xvfb 2>/dev/null; sleep 1
if [ "$kind" = deb ]; then
  sudo apt-get install -y -qq "$pkg" >/tmp/apt.log 2>&1 || { echo "apt install failed:"; tail -20 /tmp/apt.log; exit 1; }
  run=(kodare)
  echo "installed: $(dpkg-query -W -f='${Package} ${Version}' kodare)"
else
  chmod +x "$pkg"
  run=("$pkg")
fi
rm -rf ~/.config/kodare ~/.local/state/kodare ~/.local/share/kodare ~/proj
mkdir -p ~/proj && printf '# Hello from %s\n\nKodare in a test VM.\n' "$(hostname)" > ~/proj/README.md
Xvfb :99 -screen 0 1600x1000x24 >/tmp/xvfb.log 2>&1 &
sleep 2
export DISPLAY=:99 GDK_BACKEND=x11
dbus-run-session -- "${run[@]}" ~/proj >/tmp/kodare.log 2>&1 &
sleep 30
import -window root /tmp/screenshot.png
echo "== processes"
pgrep -a -f 'WebKitWebProcess|WebKitNetworkProcess|bwrap' | cut -c1-160
mine=$(readlink /proc/self/ns/user)
# The web process itself, not the bubblewrap that starts it (its command line names WebKitWebProcess too).
web=
for p in $(pgrep -f WebKitWebProcess); do
  case "$(sudo readlink "/proc/$p/exe")" in */WebKitWebProcess) web=$p && break ;; esac
done
if [ -z "$web" ]; then
  echo "RESULT: no WebKit web process is running"
else
  theirs=$(sudo readlink "/proc/$web/ns/user")
  if [ "$theirs" != "$mine" ]; then
    echo "RESULT: the web process runs in a user namespace of its own (sandboxed): $theirs"
  else
    echo "RESULT: the web process shares the session's user namespace (NOT sandboxed)"
  fi
fi
echo "== log lines about the sandbox"
grep -iE 'bwrap|sandbox|namespace|permission denied|apparmor' /tmp/kodare.log | head -20 || true
pkill -x kodare 2>/dev/null; sleep 2; pkill -x Xvfb 2>/dev/null
true
REMOTE
"$here/vm.sh" copy "$vm" :/tmp/screenshot.png "$out/screenshot.png"
"$here/vm.sh" copy "$vm" :/tmp/kodare.log "$out/kodare.log"
echo "test-package.sh: $out/report.txt, $out/screenshot.png, $out/kodare.log"
