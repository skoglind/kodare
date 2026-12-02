#!/usr/bin/env bash
# Test virtual machines for Kodare (TASK-000091): other distributions with their own kernel and security setup
# (Ubuntu's AppArmor, which a container on Fedora does not give) and a GNOME desktop, kept between runs. No sudo:
# QEMU with KVM (/dev/kvm), user-mode networking with SSH forwarded to 127.0.0.1 only, official cloud images checked
# against their published SHA-256, cloud-init (a NoCloud seed ISO) for the user `kodare` with an SSH key made here.
#
#   build/vm/vm.sh list                       the known flavours and the VMs made
#   build/vm/vm.sh create <name>              download (once) + provision; ends powered off
#   build/vm/vm.sh start <name>               boot in the background; waits for SSH
#   build/vm/vm.sh ssh <name> [command…]      a shell, or a command (stdin is passed on)
#   build/vm/vm.sh copy <name> <file> <dest>  host file → VM path;  copy <name> :<vm path> <host dest> back
#   build/vm/vm.sh screenshot <name> <file.png>  the VM's screen (a VM with a screen: the GNOME one)
#   build/vm/vm.sh stop <name>                power off (killed after 60 s)
#   build/vm/vm.sh destroy <name>             stop and delete the VM (the downloaded image is kept)
#
# Where: ${KODARE_VMS:-~/.local/share/kodare-vms}/<name>/ (disk overlay, key, seed, logs, pid) and …/images/ (the
# downloaded base images). The GNOME flavour shows its screen over VNC on 127.0.0.1:<5900+n> (e.g. `krdc vnc://…`).
set -euo pipefail

ROOT="${KODARE_VMS:-$HOME/.local/share/kodare-vms}"
IMAGES="$ROOT/images"

die() {
  echo "vm.sh: $*" >&2
  exit 1
}

# The flavours: base image, its checksum list, size, memory, CPUs, SSH port, VNC display (none: headless), packages
# and extra cloud-init commands.
flavour() {
  case "$1" in
    ubuntu-24.04 | ubuntu-24.04-gnome)
      URL=https://cloud-images.ubuntu.com/noble/current/noble-server-cloudimg-amd64.img
      SUMS=https://cloud-images.ubuntu.com/noble/current/SHA256SUMS
      BASE=noble-server-cloudimg-amd64.img
      ;;
    debian-12)
      URL=https://cloud.debian.org/images/cloud/bookworm/latest/debian-12-genericcloud-amd64.qcow2
      SUMS=https://cloud.debian.org/images/cloud/bookworm/latest/SHA512SUMS
      BASE=debian-12-genericcloud-amd64.qcow2
      ;;
    *) die "unknown VM '$1' (known: ubuntu-24.04, ubuntu-24.04-gnome, debian-12)" ;;
  esac
  case "$1" in
    ubuntu-24.04)
      DISK=20G MEM=4096 CPUS=4 PORT=2224 VNC= SEED=cdrom
      PACKAGES="xvfb xauth imagemagick dbus-x11 dbus-user-session libfuse2t64 at-spi2-core libegl1 libgl1 libgles2 libgbm1"
      EXTRA=""
      ;;
    ubuntu-24.04-gnome)
      DISK=30G MEM=6144 CPUS=4 PORT=2225 VNC=25 SEED=cdrom
      # GNOME without ubuntu-desktop-minimal: its firefox is a snap transition package, and a snap store that does not
      # answer from the VM stops the whole install.
      PACKAGES="gdm3 ubuntu-session gnome-shell gnome-shell-extension-ubuntu-dock nautilus gnome-terminal gnome-control-center xdg-desktop-portal-gnome yaru-theme-gtk yaru-theme-icon fonts-ubuntu imagemagick libfuse2t64 libegl1 libgl1 libgles2 libgbm1"
      # A real GNOME session on the VM's screen at boot: the test user logs in by itself.
      EXTRA='  - mkdir -p /etc/gdm3
  - printf "[daemon]\nAutomaticLoginEnable=true\nAutomaticLogin=kodare\n" > /etc/gdm3/custom.conf
  - systemctl set-default graphical.target'
      ;;
    debian-12)
      # Debian's cloud kernel has no SATA CD-ROM driver: the cloud-init seed goes in as a virtio disk instead.
      DISK=20G MEM=4096 CPUS=4 PORT=2226 VNC= SEED=virtio
      PACKAGES="xvfb xauth imagemagick dbus-x11 dbus-user-session libfuse2 fuse3 at-spi2-core libegl1 libgl1 libgles2 libgbm1"
      EXTRA=""
      ;;
  esac
}

dir_of() { echo "$ROOT/$1"; }
pid_of() { cat "$(dir_of "$1")/qemu.pid" 2>/dev/null || true; }
running() {
  local pid
  pid=$(pid_of "$1")
  [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null
}

ssh_opts() {
  local d
  d=$(dir_of "$1")
  echo "-i $d/id_ed25519 -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile=$d/known_hosts -o LogLevel=ERROR -o ConnectTimeout=5"
}

# Downloads the base image once and checks it against the published sum.
fetch() {
  mkdir -p "$IMAGES"
  local img="$IMAGES/$BASE"
  [ -f "$img" ] && return
  echo "Downloading $URL …"
  curl -fL --retry 3 -o "$img.part" "$URL"
  local sums algo want have
  sums=$(curl -fsSL "$SUMS")
  algo=sha256sum
  [[ "$SUMS" == *SHA512SUMS ]] && algo=sha512sum
  want=$(printf '%s\n' "$sums" | awk -v f="$BASE" '{n=$2; sub(/^\*/, "", n)} n == f {print $1}')
  [ -n "$want" ] || die "no checksum for $BASE in $SUMS"
  have=$($algo "$img.part" | awk '{print $1}')
  [ "$want" = "$have" ] || { rm -f "$img.part"; die "checksum mismatch for $BASE"; }
  mv "$img.part" "$img"
}

qemu_run() {
  # $1 name, then extra arguments.
  local name=$1 d
  shift
  d=$(dir_of "$name")
  local display=(-display none)
  # A screen over VNC, with a USB tablet: an absolute pointer, so VNC and the monitor's mouse_move place it exactly.
  [ -n "$VNC" ] && display=(-device virtio-vga -device qemu-xhci -device usb-tablet -vnc "127.0.0.1:$VNC")
  local seed="file=$d/seed.iso,media=cdrom,readonly=on"
  [ "$SEED" = virtio ] && seed="file=$d/seed.iso,if=virtio,format=raw,readonly=on"
  qemu-system-x86_64 -enable-kvm -cpu host -machine q35 -m "$MEM" -smp "$CPUS" \
    -drive "file=$d/disk.qcow2,if=virtio" -drive "$seed" \
    -nic "user,model=virtio-net-pci,hostfwd=tcp:127.0.0.1:$PORT-:22" \
    -monitor "unix:$d/monitor.sock,server,nowait" \
    "${display[@]}" "$@"
}

cmd_create() {
  local name=$1 d
  flavour "$name"
  d=$(dir_of "$name")
  [ -e "$d/disk.qcow2" ] && die "$name exists (destroy it first)"
  [ -r /dev/kvm ] && [ -w /dev/kvm ] || die "/dev/kvm is not usable"
  fetch
  mkdir -p "$d"
  qemu-img create -q -f qcow2 -F qcow2 -b "$IMAGES/$BASE" "$d/disk.qcow2" "$DISK"
  [ -f "$d/id_ed25519" ] || ssh-keygen -q -t ed25519 -N "" -C "kodare-vm-$name" -f "$d/id_ed25519"
  local pkgs="" p
  for p in $PACKAGES; do pkgs+="  - $p"$'\n'; done
  cat >"$d/user-data" <<EOF
#cloud-config
hostname: $name
users:
  - name: kodare
    sudo: ALL=(ALL) NOPASSWD:ALL
    shell: /bin/bash
    lock_passwd: true
    ssh_authorized_keys:
      - $(cat "$d/id_ed25519.pub")
package_update: true
packages:
$pkgs
runcmd:
  - echo provisioned > /var/lib/kodare-vm-provisioned
$EXTRA
power_state:
  mode: poweroff
  timeout: 60
  condition: true
EOF
  printf 'instance-id: %s\nlocal-hostname: %s\n' "$name" "$name" >"$d/meta-data"
  genisoimage -quiet -output "$d/seed.iso" -volid cidata -joliet -rock "$d/user-data" "$d/meta-data"
  echo "Provisioning $name (packages are installed; it powers off when done; log: $d/provision.log) …"
  local start=$SECONDS qp
  qemu_run "$name" -serial "file:$d/provision.log" &
  qp=$!
  while kill -0 "$qp" 2>/dev/null; do
    if [ $((SECONDS - start)) -gt 3600 ]; then
      kill "$qp" 2>/dev/null || true
      die "provisioning did not finish within an hour (see $d/provision.log)"
    fi
    sleep 5
  done
  wait "$qp" || true
  grep -q "Cloud-init v.* finished" "$d/provision.log" ||
    die "cloud-init did not finish (see $d/provision.log)"
  echo "$name provisioned in $((SECONDS - start)) s."
}

cmd_start() {
  local name=$1 d
  flavour "$name"
  d=$(dir_of "$name")
  [ -e "$d/disk.qcow2" ] || die "$name does not exist (create it first)"
  if ! running "$name"; then
    qemu_run "$name" -serial "file:$d/serial.log" -daemonize -pidfile "$d/qemu.pid"
  fi
  local i
  for i in $(seq 120); do
    # shellcheck disable=SC2046
    ssh $(ssh_opts "$name") -p "$PORT" kodare@127.0.0.1 true 2>/dev/null && {
      echo "$name is up (ssh port $PORT${VNC:+, VNC 127.0.0.1:$((5900 + VNC))})."
      return
    }
    sleep 2
  done
  die "$name did not answer on SSH (see $d/serial.log)"
}

cmd_ssh() {
  local name=$1
  shift
  flavour "$name"
  # shellcheck disable=SC2046
  exec ssh $(ssh_opts "$name") -p "$PORT" kodare@127.0.0.1 "$@"
}

cmd_copy() {
  local name=$1 from=$2 to=$3
  flavour "$name"
  if [[ "$from" == :* ]]; then
    # shellcheck disable=SC2046
    scp -q $(ssh_opts "$name") -P "$PORT" "kodare@127.0.0.1:${from#:}" "$to"
  else
    # shellcheck disable=SC2046
    scp -q $(ssh_opts "$name") -P "$PORT" "$from" "kodare@127.0.0.1:$to"
  fi
}

cmd_stop() {
  local name=$1 pid i
  flavour "$name"
  running "$name" || return 0
  pid=$(pid_of "$name")
  # shellcheck disable=SC2046
  ssh $(ssh_opts "$name") -p "$PORT" kodare@127.0.0.1 sudo poweroff 2>/dev/null || true
  for i in $(seq 60); do
    kill -0 "$pid" 2>/dev/null || return 0
    sleep 1
  done
  kill "$pid" 2>/dev/null || true
}

# A screenshot of the VM's screen (its display, as VNC shows it) through QEMU's monitor, as PNG.
cmd_screenshot() {
  local name=$1 out=$2 d
  flavour "$name"
  d=$(dir_of "$name")
  running "$name" || die "$name is not running"
  [ -n "$VNC" ] || die "$name has no screen (a headless VM)"
  rm -f "$d/screen.ppm"
  printf 'screendump %s\n' "$d/screen.ppm" | socat - "UNIX-CONNECT:$d/monitor.sock" >/dev/null
  local i
  for i in $(seq 20); do [ -s "$d/screen.ppm" ] && break; sleep 0.25; done
  magick "$d/screen.ppm" "$out"
}

cmd_destroy() {
  local name=$1
  cmd_stop "$name"
  rm -rf "$(dir_of "$name")"
  echo "$name removed (base images stay in $IMAGES)."
}

cmd_list() {
  echo "Flavours: ubuntu-24.04 (headless, Xvfb), ubuntu-24.04-gnome (GNOME desktop, VNC), debian-12 (headless)"
  local d n
  for d in "$ROOT"/*/; do
    n=$(basename "$d")
    [ "$n" = images ] && continue
    [ -e "$d/disk.qcow2" ] || continue
    if running "$n"; then echo "  $n: running"; else echo "  $n: stopped"; fi
  done
}

case "${1:-}" in
  list) cmd_list ;;
  create | start | stop | destroy)
    [ $# -eq 2 ] || die "usage: $0 $1 <name>"
    "cmd_$1" "$2"
    ;;
  ssh)
    [ $# -ge 2 ] || die "usage: $0 ssh <name> [command…]"
    shift
    cmd_ssh "$@"
    ;;
  screenshot)
    [ $# -eq 3 ] || die "usage: $0 screenshot <name> <file.png>"
    cmd_screenshot "$2" "$3"
    ;;
  copy)
    [ $# -eq 4 ] || die "usage: $0 copy <name> <file> <dest> (or :<vm path> <host dest>)"
    cmd_copy "$2" "$3" "$4"
    ;;
  *) sed -n '2,20p' "$0" | sed 's/^# \{0,1\}//' ;;
esac
