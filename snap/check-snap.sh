#!/usr/bin/env bash
# Checks an unpacked snap at /snap/kodare/current inside a clean Ubuntu 24.04 container with core24 at
# /snap/core24/current (TASK-000035; started by snap/pack-in-container.sh check / run).
#
#   check-snap.sh TRIPLET          every ELF file's interpreter, RUNPATH and libraries as core24's loader resolves
#                                  them (a library from outside /snap is a finding), its note program headers
#                                  (/fix-elf-notes.py --check), WebKit's helper paths
#   check-snap.sh TRIPLET run      also starts Kodare on Xvfb with a private D-Bus session and the environment
#                                  `snap run` gives a classic app; after 30 s its processes, the libraries they
#                                  mapped from outside /snap, its windows and a screenshot (/out)
set -uo pipefail
triplet=$1
snap=/snap/kodare/current
# core24's loader: lib/ld-linux-aarch64.so.1 on arm64, lib64/ld-linux-x86-64.so.2 on amd64.
ld=$(ls /snap/core24/current/lib/ld-linux-*.so.* /snap/core24/current/lib64/ld-linux-*.so.* 2>/dev/null | head -1)
[ -n "$ld" ] || { echo "core24 has no loader under lib/ or lib64/" >&2; exit 1; }
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq >/dev/null && apt-get install -y -qq --no-install-recommends binutils python3-minimal >/dev/null ||
  exit 1

echo "== meta/snap.yaml"
cat $snap/meta/snap.yaml
echo "== size"
du -sh $snap/ 2>/dev/null

echo "== ELF files"
elves=0 bad=0
while IFS= read -r -d '' f; do
  [ "$(head -c4 "$f" 2>/dev/null)" = $'\x7fELF' ] || continue
  elves=$((elves + 1))
  interp=$(readelf -l "$f" 2>/dev/null | sed -n 's/.*Requesting program interpreter: \(.*\)]/\1/p')
  runpath=$(readelf -d "$f" 2>/dev/null | sed -n 's/.*(\(RUNPATH\|RPATH\)).*\[\(.*\)\]/\1=\2/p')
  # Executables and libraries alike: the loader lists what this file needs, from its own RUNPATH.
  out=$("$ld" --list "$f" 2>&1)
  missing=$(grep -E 'not found' <<<"$out")
  outside=$(grep -E '=> /' <<<"$out" | grep -v '=> /snap/' || true)
  case "$f" in
    */usr/bin/kodare* | */webkit2gtk-4.1/WebKit* | */libwebkit2gtk-4.1.so*)
      echo "${f#$snap/}: interp=${interp:--} ${runpath:-no runpath}" ;;
  esac
  if [ -n "$interp" ] && [[ "$interp" != /snap/core24/current/* ]]; then
    echo "FINDING ${f#$snap/}: interpreter $interp"
    bad=$((bad + 1))
  fi
  if [ -n "$missing$outside" ]; then
    echo "FINDING ${f#$snap/}:"
    sed 's/^/    /' <<<"$missing$outside"
    bad=$((bad + 1))
  fi
done < <(find $snap/ -type f -print0)
echo "ELF files: $elves, with findings: $bad"

# Note program headers that point beside their note sections (snapcraft's patchelf 0.9; snap/fix-elf-notes.py).
echo "== ELF notes"
python3 -I /fix-elf-notes.py --check $snap/

echo "== WebKit"
lib=$(readlink -f $snap/usr/lib/$triplet/libwebkit2gtk-4.1.so.0)
echo "library: $lib"
strings -a "$lib" | grep -E 'webkit2gtk-4\.1|/snap/' | grep -v '\.\(cpp\|h\)' | sed 's/^/    /'
grep -c WEBKIT_EXEC_PATH "$lib" | sed 's/^/WEBKIT_EXEC_PATH occurrences (0: release build, not read): /'
ls -l $snap/webkit $snap/webkit/ $snap/webkit/injected-bundle/

[ "${2:-}" = run ] || exit 0

echo "== run"
apt-get install -y -qq --no-install-recommends xvfb xauth dbus dbus-x11 procps x11-utils x11-apps >/dev/null || exit 1
# The image's own user `ubuntu` (uid 1000). What `snap run kodare` sets for a classic snap (snapd snap/snapenv: no
# HOME or XDG_RUNTIME_DIR change), then the app's environment from meta/snap.yaml.
h=/home/ubuntu
envs=(SNAP=/snap/kodare/x1 SNAP_NAME=kodare SNAP_INSTANCE_NAME=kodare SNAP_REVISION=x1
  "SNAP_ARCH=$(dpkg --print-architecture)" SNAP_COMMON=/var/snap/kodare/common SNAP_DATA=/var/snap/kodare/x1
  SNAP_USER_DATA=$h/snap/kodare/x1 SNAP_USER_COMMON=$h/snap/kodare/common SNAP_REAL_HOME=$h SNAP_UID=1000
  SNAP_EUID=1000 SNAP_LIBRARY_PATH=/var/lib/snapd/lib/gl:/var/lib/snapd/lib/gl32:/var/lib/snapd/void)
while IFS= read -r line; do
  envs+=("$line")
done < <(awk '
  /^apps:/ {apps=1; next} /^[a-z]/ {apps=0; top=0}
  /^environment:/ {top=1; next}
  apps && /^  kodare:/ {k=1; next} apps && /^  [a-z]/ {k=0}
  k && /^    environment:/ {e=1; next} k && /^    [a-z]/ {e=0}
  (top && /^  [A-Z_][A-Z0-9_]*:/) || (e && /^      [A-Z_][A-Z0-9_]*:/) {sub(/^ +/, ""); sub(/: /, "="); gsub(/\$SNAP/, "/snap/kodare/x1"); print}
' $snap/meta/snap.yaml)
printf '    %s\n' "${envs[@]}"
mkdir -p /run/user/1000 && chown ubuntu /run/user/1000 && chmod 700 /run/user/1000
su ubuntu -c "cd $h && env ${envs[*]} XDG_RUNTIME_DIR=/run/user/1000 \
  xvfb-run -n 77 -s '-screen 0 1280x800x24' dbus-run-session -- /snap/kodare/x1/usr/bin/kodare \
  >/tmp/kodare.log 2>&1 &"
sleep "${RUN_SECONDS:-30}"
echo "-- processes"
ps -eo pid,ppid,args | grep -E 'kodare|WebKit|Xvfb' | grep -v grep
echo "-- libraries mapped from outside /snap (Kodare and its WebKit processes)"
for p in $(pgrep -f '/snap/kodare/x1/usr/bin/kodare|WebKitWebProcess|WebKitNetworkProcess'); do
  echo "pid $p $(tr '\0' ' ' </proc/$p/cmdline | cut -c1-100)"
  # As the processes' own user: the container has no CAP_SYS_PTRACE for root to read another user's maps.
  su ubuntu -c "cat /proc/$p/maps" | awk '$6 ~ /\.so/ && $6 !~ /^\/snap\// {print "    " $6}' | sort -u
done
echo "-- windows"
DISPLAY=:77 XAUTHORITY=$(ls /tmp/xvfb-run.*/Xauthority 2>/dev/null | head -1) xwininfo -root -tree | grep -E '"[^"]+"' | head -10
DISPLAY=:77 XAUTHORITY=$(ls /tmp/xvfb-run.*/Xauthority 2>/dev/null | head -1) xwd -root -silent >/out/kodare-snap-xvfb.xwd \
  && echo "screenshot: /out/kodare-snap-xvfb.xwd"
echo "-- log"
tail -60 /tmp/kodare.log
