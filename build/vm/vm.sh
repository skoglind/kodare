#!/usr/bin/env bash
# Test virtual machines for Kodare (TASK-000091, TASK-000119): other distributions with their own kernel and security
# setup (Ubuntu's AppArmor, which a container on Fedora does not give) and GNOME desktops, kept between runs. No sudo:
# QEMU with KVM (/dev/kvm), user-mode networking with SSH forwarded to 127.0.0.1 only, official cloud images checked
# against their published checksums, cloud-init (a NoCloud seed) for the user `kodare` with an SSH key made here.
#
#   build/vm/vm.sh list                       the known flavours and the VMs made
#   build/vm/vm.sh fetch <name>               only download (once) and check the base image
#   build/vm/vm.sh create <name>              download (once) + provision; ends powered off
#   build/vm/vm.sh start <name>               boot in the background; waits for SSH
#   build/vm/vm.sh ssh <name> [command…]      a shell, or a command (stdin is passed on)
#   build/vm/vm.sh copy <name> <file> <dest>  host file → VM path;  copy <name> :<vm path> <host dest> back
#   build/vm/vm.sh screenshot <name> <file.png>  the VM's screen (a VM with a screen: the desktop ones)
#   build/vm/vm.sh input <name> <action…>    pointer and keys on that screen: click X Y, rclick, dclick, move,
#                                             scroll X Y N, drag X1 Y1 X2 Y2, key ctrl-shift-n, type TEXT, sleep S
#   build/vm/vm.sh stop <name>                power off (killed after 60 s)
#   build/vm/vm.sh destroy <name>             stop and delete the VM (the downloaded image is kept)
#
# The host's architecture picks the images: x86_64 (amd64 images, q35) or aarch64 (arm64 images, `virt` with UEFI
# from edk2-aarch64, e.g. the Asahi machine). Where: ${KODARE_VMS:-~/.local/share/kodare-vms}/<name>/ (disk overlay,
# key, seed, UEFI variables, logs, pid) and …/images/ (the downloaded base images). The desktop flavours show their
# screen over VNC on 127.0.0.1:<5900+n> (e.g. `krdc vnc://…`). KODARE_VM_MEM / KODARE_VM_CPUS override the size.
#
# QEMU runs on the host (KODARE_VM_QEMU=native, the default when qemu-system-<arch> and qemu-img are installed) or, on
# a host without them and without sudo, from a container (KODARE_VM_QEMU=podman, the default when podman is there
# instead): rootless podman with --device /dev/kvm and --network host (the SSH and VNC ports on the host's 127.0.0.1),
# the VM folder mounted at its own path, the image localhost/kodare-qemu (built from qemu.Containerfile beside this
# script when missing; KODARE_VM_QEMU_IMAGE names another). A VM then runs as the container kodare-vm-<name>.
set -euo pipefail

ROOT="${KODARE_VMS:-$HOME/.local/share/kodare-vms}"
IMAGES="$ROOT/images"
HERE=$(cd "$(dirname "$0")" && pwd)
QEMU_IMAGE=${KODARE_VM_QEMU_IMAGE:-localhost/kodare-qemu}
KNOWN="ubuntu-24.04 ubuntu-24.04-gnome ubuntu-22.04 debian-12 fedora-gnome opensuse-tumbleweed"

die() {
  echo "vm.sh: $*" >&2
  exit 1
}

ARCH=$(uname -m)
case "$ARCH" in
  x86_64) DEBARCH=amd64 ;;
  aarch64) DEBARCH=arm64 ;;
  *) die "unsupported host architecture $ARCH (x86_64 or aarch64)" ;;
esac

# The flavours: base image, its checksum list, size, memory, CPUs, SSH port, VNC display (none: headless), how the
# seed is attached, packages and extra cloud-init commands. Ports: SSH 2224 + n, VNC display 25 + n for the same n.
flavour() {
  case "$1" in
    ubuntu-24.04 | ubuntu-24.04-gnome)
      URL=https://cloud-images.ubuntu.com/noble/current/noble-server-cloudimg-$DEBARCH.img
      SUMS=https://cloud-images.ubuntu.com/noble/current/SHA256SUMS
      ;;
    ubuntu-22.04)
      URL=https://cloud-images.ubuntu.com/jammy/current/jammy-server-cloudimg-$DEBARCH.img
      SUMS=https://cloud-images.ubuntu.com/jammy/current/SHA256SUMS
      ;;
    debian-12)
      URL=https://cloud.debian.org/images/cloud/bookworm/latest/debian-12-genericcloud-$DEBARCH.qcow2
      SUMS=https://cloud.debian.org/images/cloud/bookworm/latest/SHA512SUMS
      ;;
    fedora-gnome)
      # Fedora Cloud Base, the latest release (or $KODARE_VM_FEDORA): the file name carries the compose
      # (…-45-1.4.<arch>.qcow2), so fetch() reads it from the release's folder.
      URL=fedora SUMS=fedora
      ;;
    opensuse-tumbleweed)
      # The Minimal-VM "Cloud" appliance (with cloud-init); aarch64 is a port with a folder of its own. The name is
      # stable while the snapshot behind it moves: the first download is kept as the base.
      if [ "$ARCH" = x86_64 ]; then
        URL=https://download.opensuse.org/tumbleweed/appliances/openSUSE-Tumbleweed-Minimal-VM.x86_64-Cloud.qcow2
      else
        URL=https://download.opensuse.org/ports/aarch64/tumbleweed/appliances/openSUSE-Tumbleweed-Minimal-VM.aarch64-Cloud.qcow2
      fi
      SUMS=$URL.sha256
      ;;
    *) die "unknown VM '$1' (known: $KNOWN)" ;;
  esac
  BASE=${URL##*/}
  # The packages are what test-package.sh needs on a virtual X display (Xvfb, ImageMagick's import, a D-Bus session,
  # FUSE for an AppImage, the GL libraries) — not WebKit's own dependencies (bubblewrap): the package brings those.
  case "$1" in
    ubuntu-24.04)
      DISK=20G MEM=4096 CPUS=4 PORT=2224 VNC='' SEED=cdrom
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
      DISK=20G MEM=4096 CPUS=4 PORT=2226 VNC='' SEED=virtio
      PACKAGES="xvfb xauth imagemagick dbus-x11 dbus-user-session libfuse2 fuse3 at-spi2-core libegl1 libgl1 libgles2 libgbm1"
      EXTRA=""
      ;;
    ubuntu-22.04)
      # glibc 2.35 and WebKitGTK 2.4x of jammy: the oldest system the packages are built for.
      DISK=20G MEM=4096 CPUS=4 PORT=2227 VNC='' SEED=virtio
      PACKAGES="xvfb xauth imagemagick dbus-x11 dbus-user-session libfuse2 at-spi2-core libegl1 libgl1 libgles2 libgbm1"
      EXTRA=""
      ;;
    fedora-gnome)
      DISK=30G MEM=6144 CPUS=4 PORT=2228 VNC=28 SEED=virtio
      # dnf takes the group as @gnome-desktop (GDM, GNOME Shell, Files, Settings, the portal); Ptyxis is Fedora's
      # terminal. Xvfb and the rest for test-package.sh.
      PACKAGES="@gnome-desktop ptyxis xorg-x11-server-Xvfb xauth ImageMagick dbus-x11 fuse fuse-libs fuse3 at-spi2-core mesa-libEGL mesa-libGL mesa-libgbm"
      # GDM logs the test user in by itself, without GNOME's first-login tour or GNOME Shell's welcome dialog (a
      # system dconf default: the dialog counts as shown).
      EXTRA='  - mkdir -p /etc/gdm /home/kodare/.config /etc/dconf/db/local.d
  - printf "[daemon]\nAutomaticLoginEnable=true\nAutomaticLogin=kodare\nInitialSetupEnable=false\n" > /etc/gdm/custom.conf
  - echo yes > /home/kodare/.config/gnome-initial-setup-done
  - chown -R kodare:kodare /home/kodare/.config
  - printf "[org/gnome/shell]\nwelcome-dialog-last-shown-version=\x27999\x27\n" > /etc/dconf/db/local.d/00-kodare-vm
  - dconf update
  - systemctl set-default graphical.target'
      ;;
    opensuse-tumbleweed)
      # KDE Plasma (Wayland) on the VM's screen, as openSUSE's KDE install has it (TASK-000121): the kde_plasma
      # pattern with SDDM, Konsole and Dolphin; Xvfb and the rest for test-package.sh too (the Minimal-VM has no
      # dbus-run-session and no fonts of its own).
      DISK=30G MEM=4096 CPUS=4 PORT=2229 VNC=29 SEED=virtio
      PACKAGES="patterns-kde-kde_plasma sddm konsole dolphin sudo xorg-x11-server-Xvfb xauth ImageMagick dbus-1-daemon dejavu-fonts libfuse2 fuse3 at-spi2-core Mesa-libEGL1 Mesa-libGL1 libgbm1"
      # SDDM logs the test user in by itself into Plasma (Wayland; openSUSE names the session plasmawayland); no
      # screen locking (the user has no password) and no Welcome Center on the first login.
      EXTRA='  - mkdir -p /etc/sddm.conf.d /etc/xdg
  - s=$(ls /usr/share/wayland-sessions | grep -m1 ^plasma); printf "[Autologin]\nUser=kodare\nSession=%s\n" "${s%.desktop}" > /etc/sddm.conf.d/50-kodare-vm.conf
  - printf "[Daemon]\nAutolock=false\nLockOnResume=false\nTimeout=0\n" > /etc/xdg/kscreenlockerrc
  - printf "[General]\nShouldShow=false\n" > /etc/xdg/plasma-welcomerc
  - sed -i "s/^DISPLAYMANAGER=.*/DISPLAYMANAGER=\"sddm\"/; s/^DISPLAYMANAGER_AUTOLOGIN=.*/DISPLAYMANAGER_AUTOLOGIN=\"kodare\"/" /etc/sysconfig/displaymanager || true
  - update-alternatives --set default-displaymanager /usr/lib/X11/displaymanagers/sddm || true
  - systemctl enable display-manager.service || systemctl enable sddm.service || true
  - systemctl set-default graphical.target'
      ;;
  esac
  if [ "$ARCH" = aarch64 ]; then
    # `virt` has no IDE/SATA: the seed is a virtio disk. The Asahi machine has 16 GB: 4 GB per VM, one at a time.
    SEED=virtio
    [ "$MEM" -gt 4096 ] && MEM=4096
  fi
  MEM=${KODARE_VM_MEM:-$MEM}
  CPUS=${KODARE_VM_CPUS:-$CPUS}
}

# Where QEMU runs (QMODE): native, or podman (see the header). Decided once; the container image is built here.
qemu_mode() {
  [ -n "${QMODE:-}" ] && return
  QMODE=${KODARE_VM_QEMU:-}
  if [ -z "$QMODE" ]; then
    QMODE=native
    if ! command -v "qemu-system-$ARCH" >/dev/null || ! command -v qemu-img >/dev/null; then
      command -v podman >/dev/null && QMODE=podman
    fi
  fi
  case "$QMODE" in
    native)
      command -v "qemu-system-$ARCH" >/dev/null || die "qemu-system-$ARCH is not installed (or use KODARE_VM_QEMU=podman)"
      command -v qemu-img >/dev/null || die "qemu-img is not installed (or use KODARE_VM_QEMU=podman)"
      ;;
    podman)
      command -v podman >/dev/null || die "KODARE_VM_QEMU=podman, but podman is not installed"
      if ! podman image exists "$QEMU_IMAGE"; then
        [ "$QEMU_IMAGE" = localhost/kodare-qemu ] || die "no container image $QEMU_IMAGE"
        echo "Building the container image $QEMU_IMAGE (QEMU, once) …"
        podman build -q -t "$QEMU_IMAGE" -f "$HERE/qemu.Containerfile" "$HERE" >/dev/null
      fi
      ;;
    *) die "KODARE_VM_QEMU is native or podman, not '$QMODE'" ;;
  esac
}

# The container a VM runs in (podman mode) and the podman options every QEMU container gets: KVM, the VM folder at
# its own path (with SELinux labelling off, so the disks keep their labels), and the host's network (hostfwd and VNC
# listen on the host's 127.0.0.1).
ctr_of() { echo "kodare-vm-$1"; }
podman_opts() {
  echo "--device /dev/kvm --network host --security-opt label=disable -v $ROOT:$ROOT"
}

# A QEMU tool (qemu-img, or a copy out of the firmware folder) on the host or in a throwaway container.
qtool() {
  qemu_mode
  if [ "$QMODE" = native ]; then
    "$@"
  else
    # shellcheck disable=SC2046
    podman run --rm $(podman_opts) "$QEMU_IMAGE" "$@"
  fi
}

dir_of() { echo "$ROOT/$1"; }
pid_of() { cat "$(dir_of "$1")/qemu.pid" 2>/dev/null || true; }
running() {
  local pid
  qemu_mode
  if [ "$QMODE" = podman ]; then
    [ "$(podman container inspect -f '{{.State.Running}}' "$(ctr_of "$1")" 2>/dev/null)" = true ]
    return
  fi
  pid=$(pid_of "$1")
  [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null
}

ssh_opts() {
  local d
  d=$(dir_of "$1")
  echo "-i $d/id_ed25519 -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile=$d/known_hosts -o LogLevel=ERROR -o ConnectTimeout=5"
}

# Fedora: the latest release in releases/ (or $KODARE_VM_FEDORA), its Generic qcow2 and CHECKSUM file.
resolve_fedora() {
  local top=https://dl.fedoraproject.org/pub/fedora/linux/releases rel list sumsfile
  rel=${KODARE_VM_FEDORA:-$(curl -fsSL "$top/" | grep -oE 'href="[0-9]+/"' | grep -oE '[0-9]+' | sort -n | tail -1)}
  [ -n "$rel" ] || die "could not find the latest Fedora release in $top"
  list=$(curl -fsSL "$top/$rel/Cloud/$ARCH/images/")
  BASE=$(grep -oE "Fedora-Cloud-Base-Generic-$rel-[0-9.]+\.$ARCH\.qcow2" <<<"$list" | sort -uV | tail -1)
  sumsfile=$(grep -oE "Fedora-Cloud-$rel-[0-9.]+-$ARCH-CHECKSUM" <<<"$list" | sort -uV | tail -1)
  [ -n "$BASE" ] && [ -n "$sumsfile" ] || die "no Fedora $rel Cloud Base image for $ARCH in $top"
  # The image from a mirror (download.… redirects), the checksums from Fedora's own server.
  URL=https://download.fedoraproject.org/pub/fedora/linux/releases/$rel/Cloud/$ARCH/images/$BASE
  SUMS=$top/$rel/Cloud/$ARCH/images/$sumsfile
}

# Downloads the base image once and checks it against the published sum. Checksum lists come as `<hash> [*]<file>`
# (Ubuntu, Debian, openSUSE) or `SHA256 (<file>) = <hash>` (Fedora); the hash's length picks SHA-256 or SHA-512.
fetch() {
  mkdir -p "$IMAGES"
  [ "$URL" = fedora ] && resolve_fedora
  local img="$IMAGES/$BASE"
  [ -f "$img" ] && return
  echo "Downloading $URL …"
  curl -fL --retry 3 -o "$img.part" "$URL"
  local sums want have algo
  sums=$(curl -fsSL "$SUMS")
  want=$(printf '%s\n' "$sums" | awk -v f="$BASE" '
    $1 ~ /^SHA(256|512)$/ && $2 == "(" f ")" { print $4; exit }
    { n = $2; sub(/^\*/, "", n) } n == f { print $1; exit }')
  case ${#want} in
    64) algo=sha256sum ;;
    128) algo=sha512sum ;;
    *) die "no checksum for $BASE in $SUMS" ;;
  esac
  have=$($algo "$img.part" | awk '{print $1}')
  [ "$want" = "$have" ] || {
    rm -f "$img.part"
    die "checksum mismatch for $BASE"
  }
  mv "$img.part" "$img"
}

# aarch64: the UEFI firmware (code, read-only) and the template of its variable store (each VM gets a writable copy).
firmware() {
  local pair
  qemu_mode
  if [ "$QMODE" = podman ]; then
    # The image's Fedora edk2-aarch64, its build without debug output on the serial console.
    FW_CODE=/usr/share/edk2/aarch64/QEMU_EFI-silent-pflash.raw FW_VARS=/usr/share/edk2/aarch64/vars-template-pflash.raw
    return
  fi
  for pair in /usr/share/edk2/aarch64/QEMU_EFI-pflash.raw:/usr/share/edk2/aarch64/vars-template-pflash.raw \
    /usr/share/AAVMF/AAVMF_CODE.fd:/usr/share/AAVMF/AAVMF_VARS.fd \
    /usr/share/qemu/edk2-aarch64-code.fd:/usr/share/qemu/edk2-arm-vars.fd; do
    if [ -r "${pair%%:*}" ] && [ -r "${pair#*:}" ]; then
      FW_CODE=${pair%%:*} FW_VARS=${pair#*:}
      return
    fi
  done
  die "no UEFI firmware for aarch64 (install edk2-aarch64)"
}

# Runs QEMU for a VM: $1 name, $2 fg (in the foreground) or bg (in the background, detached), then extra arguments.
# Native: bg is QEMU's -daemonize with a pid file. Podman: the container kodare-vm-<name>, detached for bg.
qemu_exec() {
  local name=$1 how=$2 ctr
  shift 2
  qemu_mode
  if [ "$QMODE" = native ]; then
    if [ "$how" = bg ]; then
      "$@" -daemonize -pidfile "$(dir_of "$name")/qemu.pid"
    else
      "$@"
    fi
    return
  fi
  ctr=$(ctr_of "$name")
  podman rm -f "$ctr" >/dev/null 2>&1 || true
  local detach=()
  [ "$how" = bg ] && detach=(-d)
  # shellcheck disable=SC2046
  podman run "${detach[@]}" --rm --name "$ctr" $(podman_opts) "$QEMU_IMAGE" "$@" >/dev/null
}

qemu_run() {
  # $1 name, $2 fg or bg, then extra arguments.
  local name=$1 how=$2 d
  shift 2
  d=$(dir_of "$name")
  local seed="file=$d/seed.iso,media=cdrom,readonly=on"
  [ "$SEED" = virtio ] && seed="file=$d/seed.iso,if=virtio,format=raw,readonly=on"
  local common=(-m "$MEM" -smp "$CPUS"
    -drive "file=$d/disk.qcow2,if=virtio" -drive "$seed"
    -nic "user,model=virtio-net-pci,hostfwd=tcp:127.0.0.1:$PORT-:22"
    -monitor "unix:$d/monitor.sock,server,nowait")
  local display=(-display none)
  if [ "$ARCH" = x86_64 ]; then
    # A screen over VNC, with a USB tablet: an absolute pointer, so VNC and the monitor's mouse_move place it exactly.
    [ -n "$VNC" ] && display=(-device virtio-vga -device qemu-xhci -device usb-tablet -vnc "127.0.0.1:$VNC")
    qemu_exec "$name" "$how" qemu-system-x86_64 -enable-kvm -cpu host -machine q35 "${common[@]}" "${display[@]}" "$@"
  else
    # `virt` has no VGA and no PS/2: a virtio GPU, and a USB keyboard beside the tablet.
    [ -n "$VNC" ] && display=(-device virtio-gpu-pci -device qemu-xhci -device usb-tablet -device usb-kbd
      -vnc "127.0.0.1:$VNC")
    firmware
    [ -f "$d/efivars.fd" ] || qtool cp "$FW_VARS" "$d/efivars.fd"
    qemu_exec "$name" "$how" qemu-system-aarch64 -enable-kvm -cpu host -machine virt,gic-version=host \
      -drive "if=pflash,format=raw,unit=0,readonly=on,file=$FW_CODE" \
      -drive "if=pflash,format=raw,unit=1,file=$d/efivars.fd" \
      -device virtio-rng-pci "${common[@]}" "${display[@]}" "$@"
  fi
}

cmd_fetch() {
  flavour "$1"
  fetch
  echo "$IMAGES/$BASE"
}

cmd_create() {
  local name=$1 d
  flavour "$name"
  d=$(dir_of "$name")
  [ -e "$d/disk.qcow2" ] && die "$name exists (destroy it first)"
  [ -r /dev/kvm ] && [ -w /dev/kvm ] || die "/dev/kvm is not usable"
  qemu_mode
  [ "$ARCH" = aarch64 ] && firmware
  fetch
  mkdir -p "$d"
  qtool qemu-img create -q -f qcow2 -F qcow2 -b "$IMAGES/$BASE" "$d/disk.qcow2" "$DISK"
  [ -f "$d/id_ed25519" ] || ssh-keygen -q -t ed25519 -N "" -C "kodare-vm-$name" -f "$d/id_ed25519"
  local pkgs="" p
  for p in $PACKAGES; do pkgs+="  - \"$p\""$'\n'; done  # quoted: "@group" is not plain YAML
  # The last command writes a marker to the serial port itself: on aarch64 the kernel's console is not always the
  # serial port the log is read from (cloud-init's "finished" line then goes elsewhere).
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
  - sh -c 'for t in /dev/ttyS0 /dev/ttyAMA0; do [ -c \$t ] && echo kodare-vm-provisioned > \$t; done; true'
power_state:
  mode: poweroff
  timeout: 60
  condition: true
EOF
  printf 'instance-id: %s\nlocal-hostname: %s\n' "$name" "$name" >"$d/meta-data"
  genisoimage -quiet -output "$d/seed.iso" -volid cidata -joliet -rock "$d/user-data" "$d/meta-data"
  echo "Provisioning $name (packages are installed; it powers off when done; log: $d/provision.log) …"
  local start=$SECONDS qp
  qemu_run "$name" fg -serial "file:$d/provision.log" &
  qp=$!
  while kill -0 "$qp" 2>/dev/null; do
    if [ $((SECONDS - start)) -gt 3600 ]; then
      kill "$qp" 2>/dev/null || true
      die "provisioning did not finish within an hour (see $d/provision.log)"
    fi
    sleep 5
  done
  wait "$qp" || true
  grep -qaE "Cloud-init v.* finished|kodare-vm-provisioned" "$d/provision.log" ||
    die "cloud-init did not finish (see $d/provision.log)"
  echo "$name provisioned in $((SECONDS - start)) s."
}

cmd_start() {
  local name=$1 d
  flavour "$name"
  d=$(dir_of "$name")
  [ -e "$d/disk.qcow2" ] || die "$name does not exist (create it first)"
  if ! running "$name"; then
    qemu_run "$name" bg -serial "file:$d/serial.log"
  fi
  for _ in $(seq 120); do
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
  local name=$1 pid
  flavour "$name"
  running "$name" || return 0
  pid=$(pid_of "$name")
  # shellcheck disable=SC2046
  ssh $(ssh_opts "$name") -p "$PORT" kodare@127.0.0.1 sudo poweroff 2>/dev/null || true
  for _ in $(seq 60); do
    running "$name" || return 0
    sleep 1
  done
  if [ "$QMODE" = podman ]; then
    podman stop -t 5 "$(ctr_of "$name")" >/dev/null 2>&1 || true
  else
    kill "$pid" 2>/dev/null || true
  fi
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
  for _ in $(seq 20); do
    [ -s "$d/screen.ppm" ] && break
    sleep 0.25
  done
  magick "$d/screen.ppm" "$out"
}

# Input on the VM's screen: pointer actions over VNC (vnc-pointer.py: the monitor's mouse_move does not move the USB
# tablet on aarch64), keys through the monitor's sendkey (QEMU key names: ctrl-shift-n, ret, esc, …; `type` maps
# the characters of a US keyboard).
cmd_input() {
  local name=$1 d here
  shift
  flavour "$name"
  d=$(dir_of "$name")
  here=$(cd "$(dirname "$0")" && pwd)
  running "$name" || die "$name is not running"
  [ -n "$VNC" ] || die "$name has no screen (a headless VM)"
  sendkey() { printf 'sendkey %s\n' "$1" | socat - "UNIX-CONNECT:$d/monitor.sock" >/dev/null; }
  local t i c k
  while [ $# -gt 0 ]; do
    case "$1" in
      move | click | rclick | dclick)
        [ $# -ge 3 ] || die "input: $1 X Y"
        python3 -I "$here/vnc-pointer.py" $((5900 + VNC)) "$1" "$2" "$3"
        shift 3
        ;;
      scroll)
        [ $# -ge 4 ] || die "input: scroll X Y N"
        python3 -I "$here/vnc-pointer.py" $((5900 + VNC)) scroll "$2" "$3" "$4"
        shift 4
        ;;
      drag)
        [ $# -ge 5 ] || die "input: drag X1 Y1 X2 Y2"
        python3 -I "$here/vnc-pointer.py" $((5900 + VNC)) drag "$2" "$3" "$4" "$5"
        shift 5
        ;;
      key)
        [ $# -ge 2 ] || die "input: key KEYS"
        sendkey "$2"
        shift 2
        ;;
      type)
        [ $# -ge 2 ] || die "input: type TEXT"
        t=$2
        for ((i = 0; i < ${#t}; i++)); do
          c=${t:i:1}
          case "$c" in
            ' ') k=spc ;; '.') k=dot ;; ',') k=comma ;; '-') k=minus ;; '=') k=equal ;; '/') k=slash ;;
            ';') k=semicolon ;; "'") k=apostrophe ;; '[') k=bracket_left ;; ']') k=bracket_right ;;
            '\') k=backslash ;; '`') k=grave_accent ;; ':') k=shift-semicolon ;; '_') k=shift-minus ;;
            '+') k=shift-equal ;; '?') k=shift-slash ;; '"') k=shift-apostrophe ;; '|') k=shift-backslash ;;
            '~') k=shift-grave_accent ;; '!') k=shift-1 ;; '@') k=shift-2 ;; '#') k=shift-3 ;; '$') k=shift-4 ;;
            '%') k=shift-5 ;; '^') k=shift-6 ;; '&') k=shift-7 ;; '*') k=shift-8 ;; '(') k=shift-9 ;;
            ')') k=shift-0 ;; '<') k=shift-comma ;; '>') k=shift-dot ;; '{') k=shift-bracket_left ;;
            '}') k=shift-bracket_right ;; [A-Z]) k="shift-${c,,}" ;; [a-z0-9]) k=$c ;;
            *) die "input: type cannot send '$c'" ;;
          esac
          sendkey "$k"
          sleep 0.04
        done
        shift 2
        ;;
      sleep)
        [ $# -ge 2 ] || die "input: sleep SECONDS"
        sleep "$2"
        shift 2
        ;;
      *) die "input: unknown action '$1' (move, click, rclick, dclick, scroll, drag, key, type, sleep)" ;;
    esac
  done
}

cmd_destroy() {
  local name=$1
  cmd_stop "$name"
  rm -rf "$(dir_of "$name")"
  echo "$name removed (base images stay in $IMAGES)."
}

cmd_list() {
  echo "Flavours ($ARCH): ubuntu-24.04 (headless, Xvfb), ubuntu-24.04-gnome (GNOME, VNC :25), ubuntu-22.04 (headless),"
  echo "  debian-12 (headless), fedora-gnome (GNOME, VNC :28), opensuse-tumbleweed (KDE Plasma, VNC :29)"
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
  fetch | create | start | stop | destroy)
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
  input)
    [ $# -ge 3 ] || die "usage: $0 input <name> <action…> (click X Y, scroll X Y N, key ctrl-l, type TEXT, …)"
    shift
    cmd_input "$@"
    ;;
  copy)
    [ $# -eq 4 ] || die "usage: $0 copy <name> <file> <dest> (or :<vm path> <host dest>)"
    cmd_copy "$2" "$3" "$4"
    ;;
  *) sed -n "2,/^set -euo/{/^#/p}" "$0" | sed "s/^# \{0,1\}//" ;;
esac
