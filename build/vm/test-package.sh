#!/usr/bin/env bash
# Runs a Kodare package in a test VM (TASK-000091, TASK-000049, TASK-000119): the AppImage, the .deb or the RPM, with a
# small project and a fresh configuration (so the setup guide opens), for 30 s; then a screenshot and whether WebKit's
# web process runs sandboxed (in a user namespace of its own, as bubblewrap puts it) — the point of checking on Ubuntu
# 24.04, whose AppArmor restricts unprivileged user namespaces.
#
#   build/vm/test-package.sh <vm> <package.AppImage | package.deb | package.rpm> [<out dir>]
#
# Where it runs: in the VM's desktop session when it has one (the GNOME VMs: GDM logs the test user in, Wayland; the
# screenshot is the VM's screen), else on a virtual X display (Xvfb). The .deb goes in with apt, the RPM with dnf or
# zypper (whichever the VM has; unsigned, it is a local build). The VM is started if it is not running and left
# running. The out dir (default ./vm-test-<vm>) gets screenshot.png, kodare.log and report.txt.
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

case "$pkg" in
  *.AppImage) remote=/tmp/kodare.AppImage kind=appimage ;;
  *.deb) remote=/tmp/kodare.deb kind=deb ;;
  *.rpm) remote=/tmp/kodare.rpm kind=rpm ;;
  *)
    echo "test-package.sh: an .AppImage, a .deb or an .rpm" >&2
    exit 1
    ;;
esac
"$here/vm.sh" start "$vm"
"$here/vm.sh" copy "$vm" "$pkg" "$remote"

# Part 1: install, a fresh configuration, start Kodare (detached: the SSH session ends here).
"$here/vm.sh" ssh "$vm" bash -s -- "$kind" "$remote" <<'REMOTE' | tee "$out/report.txt"
set -u
kind=$1 pkg=$2
echo "== $(. /etc/os-release; echo "$PRETTY_NAME"), kernel $(uname -r), $(uname -m), $(ldd --version | head -1)"
echo "kernel.apparmor_restrict_unprivileged_userns = $(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null || echo n/a)"
echo "kernel.unprivileged_userns_clone = $(cat /proc/sys/kernel/unprivileged_userns_clone 2>/dev/null || echo n/a)"
echo "user.max_user_namespaces = $(cat /proc/sys/user/max_user_namespaces 2>/dev/null || echo n/a)"
# Exact names only: the test user is called kodare too, and its SSH session must live.
pkill -x kodare 2>/dev/null; pkill -x Xvfb 2>/dev/null; sleep 1
case "$kind" in
  deb)
    sudo apt-get install -y -qq "$pkg" >/tmp/install.log 2>&1 || { echo "apt install failed:"; tail -20 /tmp/install.log; exit 1; }
    run=(kodare)
    echo "installed: $(dpkg-query -W -f='${Package} ${Version}' kodare)"
    ;;
  rpm)
    if command -v dnf >/dev/null; then
      sudo dnf install -y "$pkg" >/tmp/install.log 2>&1 || { echo "dnf install failed:"; tail -20 /tmp/install.log; exit 1; }
    else
      sudo zypper --non-interactive install --allow-unsigned-rpm "$pkg" >/tmp/install.log 2>&1 ||
        { echo "zypper install failed:"; tail -20 /tmp/install.log; exit 1; }
    fi
    run=(kodare)
    echo "installed: $(rpm -q kodare)"
    ;;
  *)
    chmod +x "$pkg"
    run=("$pkg")
    ;;
esac
webkit=$( (dpkg-query -W -f='${Version}' libwebkit2gtk-4.1-0 || rpm -q --qf '%{VERSION}' webkit2gtk4.1 ||
  rpm -q --qf '%{VERSION}' libwebkit2gtk-4_1-0) 2>/dev/null | grep -v 'not installed' | head -1)
echo "WebKitGTK 4.1 of the system: ${webkit:-not installed}; bubblewrap: $(bwrap --version 2>/dev/null || echo not installed)"
rm -rf ~/.config/kodare ~/.local/state/kodare ~/.local/share/kodare ~/proj
mkdir -p ~/proj && printf '# Hello from %s\n\nKodare in a test VM.\n' "$(hostname)" > ~/proj/README.md
uid=$(id -u)
# The session's Wayland socket: wayland-0 under GNOME, wayland-1 under KDE Plasma after SDDM's greeter.
wl=$(cd "/run/user/$uid" 2>/dev/null && for s in wayland-[0-9]; do [ -S "$s" ] && echo "$s" && break; done)
if [ -n "$wl" ] && [ -S "/run/user/$uid/bus" ]; then
  echo "display: the desktop session (Wayland, $wl)"
  export WAYLAND_DISPLAY=$wl XDG_RUNTIME_DIR=/run/user/$uid DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/$uid/bus
  # The desktop's own variables (which desktop, the X display of Xwayland, data folders), as the session has them.
  eval "$(systemctl --user show-environment 2>/dev/null | grep -E '^(XDG_CURRENT_DESKTOP|XDG_SESSION_DESKTOP|XDG_SESSION_TYPE|DESKTOP_SESSION|DISPLAY|XDG_DATA_DIRS|KDE_FULL_SESSION|KDE_SESSION_VERSION)=' | sed 's/^/export /')"
  # A user without a password cannot open a locked screen.
  gsettings set org.gnome.desktop.screensaver lock-enabled false 2>/dev/null
  gsettings set org.gnome.desktop.session idle-delay 0 2>/dev/null
  loginctl unlock-sessions 2>/dev/null
  setsid -f "${run[@]}" ~/proj >/tmp/kodare.log 2>&1 </dev/null
  echo session >/tmp/kodare-display
else
  echo "display: Xvfb"
  setsid -f Xvfb :99 -screen 0 1600x1000x24 >/tmp/xvfb.log 2>&1 </dev/null
  sleep 2
  DISPLAY=:99 GDK_BACKEND=x11 setsid -f dbus-run-session -- "${run[@]}" ~/proj >/tmp/kodare.log 2>&1 </dev/null
  echo xvfb >/tmp/kodare-display
fi
true
REMOTE
sleep 30
display=$("$here/vm.sh" ssh "$vm" cat /tmp/kodare-display)
if [ "$display" = session ]; then
  "$here/vm.sh" screenshot "$vm" "$out/screenshot.png"
else
  "$here/vm.sh" ssh "$vm" 'DISPLAY=:99 import -window root /tmp/screenshot.png'
  "$here/vm.sh" copy "$vm" :/tmp/screenshot.png "$out/screenshot.png"
fi

# Part 2: what runs (the web process's user namespace, the terminals' shells), then stop.
"$here/vm.sh" ssh "$vm" bash -s <<'REMOTE' | tee -a "$out/report.txt"
set -u
echo "== processes"
app=$(pgrep -x kodare | head -1)
if [ -n "$app" ]; then
  echo "kodare runs (pid $app, $(ps -o rss= -p "$app" | awk '{printf "%d MB", $1/1024}'))"
  echo "its children (terminals' shells among them):"
  ps --ppid "$app" -o pid=,comm= | sed 's/^/  /'
else
  echo "RESULT: kodare is NOT running (exited or crashed; see kodare.log)"
fi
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
echo "== log lines with errors or warnings"
grep -iE 'error|warn|fail|panic|critical' /tmp/kodare.log | head -20 || true
pkill -x kodare 2>/dev/null; sleep 2; pkill -x Xvfb 2>/dev/null
true
REMOTE
"$here/vm.sh" copy "$vm" :/tmp/kodare.log "$out/kodare.log"
echo "test-package.sh: $out/report.txt, $out/screenshot.png, $out/kodare.log"
