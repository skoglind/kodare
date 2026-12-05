#!/usr/bin/env bash
# Packs the snap without snapd, LXD or sudo (TASK-000035): `snapcraft pack --destructive-mode` in a rootless podman
# Ubuntu 24.04 container, with snapcraft and core24 fetched from the Snap Store's public API and unsquashed to
# /snap/<name>/current (snapd too, for its `snap pack`). For checking snap/snapcraft.yaml on a machine without snapd; CI and the store build with
# snapcore/action-build (LXD) and the real yaml.
#
#   snap/pack-in-container.sh pack     build the .snap for this machine's architecture into $OUT
#   snap/pack-in-container.sh check    unsquash $OUT/kodare_*.snap to /snap/kodare/current in a clean Ubuntu 24.04
#                                      container and report ELF interpreters, missing libraries and WebKit's paths
#   snap/pack-in-container.sh run      check, then start Kodare from it on Xvfb (private D-Bus) and list its processes
#   snap/pack-in-container.sh clean    remove the containers and the work folder (not $OUT, not the pulled image)
#
# Work folder: $WORK (default .kodare/build/snap, ignored by Git); output: $OUT (default $WORK/out). Differences
# from a real build, all forced by destructive mode without snapd: build-snaps cannot be installed, so the
# container gets Node 22 (nodejs.org, checksum checked) and rustup (sh.rustup.rs) beforehand and a copy of the yaml
# without `build-snaps`; snapcraft's snapctl is a stub (no snap configuration); the source is a copy of the working
# tree with build/version-pin written (as the public export does), so build/version.sh needs no history.
set -euo pipefail

repo="$(cd "$(dirname "$0")/.." && pwd)"
WORK="${WORK:-$repo/.kodare/build/snap}"
OUT="${OUT:-$WORK/out}"
IMAGE="${IMAGE:-docker.io/library/ubuntu:24.04}"
NODE_MAJOR=22
JOBS="${JOBS:-4}"
store=https://api.snapcraft.io/v2/snaps/info
case "$(uname -m)" in
  x86_64) arch=amd64 node_arch=x64 ;;
  aarch64) arch=arm64 node_arch=arm64 ;;
  *) echo "unsupported architecture $(uname -m)" >&2; exit 1 ;;
esac

# Fetches the stable revision of snap $1 for $arch and unsquashes it to $WORK/root/snap/$1/current.
fetch_snap() {
  local name=$1 dir="$WORK/root/snap/$1"
  [ -e "$dir/current/meta/snap.yaml" ] && return
  mkdir -p "$WORK/dl" "$dir"
  local info url rev
  info=$(curl -fsS -H 'Snap-Device-Series: 16' "$store/$name?architecture=$arch&fields=download,revision")
  read -r rev url < <(python3 -I -c '
import json, sys
d = json.loads(sys.argv[1])
c = next(c for c in d["channel-map"] if c["channel"]["name"] == "stable" and c["channel"]["architecture"] == sys.argv[2])
print(c["revision"], c["download"]["url"])' "$info" "$arch")
  # The store answers 429 to downloads in quick succession; curl retries those.
  curl -fsSL --retry 5 --retry-delay 20 -o "$WORK/dl/${name}_$rev.snap" "$url"
  # As a user, unsquashfs cannot create core24's device nodes (dev/null, …; nothing here needs them) and exits 2 for
  # that: only other errors count.
  if ! unsquashfs -q -f -no-xattrs -d "$dir/$rev" "$WORK/dl/${name}_$rev.snap" >/dev/null 2>"$WORK/dl/$name.err"; then
    if grep -v -e '^$' -e 'could not create character device .*not superuser' "$WORK/dl/$name.err" >&2 ||
      [ ! -e "$dir/$rev/meta/snap.yaml" ]; then
      echo "unsquashfs failed for $name" >&2
      exit 1
    fi
  fi
  # core24's var/lib/snapd/void is mode 0111: readable, so tools that walk the tree (prettier) do not stop there.
  chmod -R u+rX "$dir/$rev"
  ln -sfn "$rev" "$dir/current"
}

# The working tree (tracked and untracked, not ignored) with build/version-pin, in $WORK/project; snapcraft's own
# parts/, stage/ and prime/ stay, so a second run continues where the last one stopped.
copy_source() {
  mkdir -p "$WORK/project"
  find "$WORK/project" -mindepth 1 -maxdepth 1 ! -name parts ! -name stage ! -name prime -exec rm -rf {} +
  (cd "$repo" && git ls-files -z -co --exclude-standard | tar --null -T - -cf -) | tar -C "$WORK/project" -xf -
  "$repo/build/version.sh" >"$WORK/project/build/version-pin"
  # Destructive mode cannot install build-snaps (no snapd): the container has Node and rustup instead.
  python3 -I - "$WORK/project/snap/snapcraft.yaml" <<'EOF'
import re, sys
p = sys.argv[1]
text = open(p).read()
text, n = re.subn(r"\n    build-snaps:\n(      - .*\n)+", "\n", text)
assert n == 1, "build-snaps block not found"
open(p, "w").write(text)
EOF
}

pack() {
  fetch_snap core24
  fetch_snap snapcraft
  fetch_snap snapd
  copy_source
  mkdir -p "$OUT"
  podman rm -f kodare-snap-pack >/dev/null 2>&1 || true
  podman run --rm --name kodare-snap-pack \
    -v "$WORK/root/snap/core24:/snap/core24:ro,z" \
    -v "$WORK/root/snap/snapcraft:/snap/snapcraft:ro,z" \
    -v "$WORK/root/snap/snapd:/snap/snapd:ro,z" \
    -v "$WORK/project:/project:z" \
    -v "$OUT:/out:z" \
    -e NODE_MAJOR="$NODE_MAJOR" -e NODE_ARCH="$node_arch" -e CARGO_BUILD_JOBS="$JOBS" -e LANG=C.UTF-8 \
    -w /project "$IMAGE" bash -euo pipefail -c '
      export DEBIAN_FRONTEND=noninteractive
      apt-get update -q
      apt-get install -y -q --no-install-recommends ca-certificates curl xz-utils git sudo patchelf file
      sums=$(curl -fsS "https://nodejs.org/dist/latest-v$NODE_MAJOR.x/SHASUMS256.txt")
      tarball=$(sed -n "s/^[0-9a-f]\{64\}  \(node-v.*-linux-$NODE_ARCH\.tar\.xz\)$/\1/p" <<<"$sums")
      curl -fsSLO "https://nodejs.org/dist/latest-v$NODE_MAJOR.x/$tarball"
      grep "  $tarball\$" <<<"$sums" | sha256sum -c -
      tar -C /usr/local --strip-components=1 -xJf "$tarball" && rm "$tarball"
      curl -fsS --proto =https https://sh.rustup.rs | sh -s -- -y -q --profile minimal --default-toolchain none
      export PATH="/root/.cargo/bin:$PATH"
      # What `snap run snapcraft` would set.
      export SNAP=/snap/snapcraft/current SNAP_NAME=snapcraft SNAP_INSTANCE_NAME=snapcraft SNAP_ARCH='"$arch"' \
        SNAP_VERSION=$(sed -n "s/^version: //p" /snap/snapcraft/current/meta/snap.yaml) \
        SNAP_REVISION=$(basename "$(readlink /snap/snapcraft/current)") \
        SNAP_COMMON=/var/snap/snapcraft/common SNAP_DATA=/var/snap/snapcraft/current \
        SNAP_USER_COMMON=/root/snap/snapcraft/common SNAP_USER_DATA=/root/snap/snapcraft/current
      export PATH="$SNAP/libexec/snapcraft:$PATH" CRYPTOGRAPHY_OPENSSL_NO_LEGACY=1
      # Run as a snap, snapcraft reads its snap configuration through snapctl: none here.
      printf "#!/bin/sh\necho \"{}\"\n" >/usr/bin/snapctl && chmod 755 /usr/bin/snapctl
      # snapcraft packs with `snap pack` (client side only: no daemon needed), from the snapd snap.
      ln -sf /snap/snapd/current/usr/bin/snap /usr/bin/snap
      # snapcraft refuses an output folder outside the project.
      "$SNAP/bin/python" "$SNAP/bin/snapcraft" pack --destructive-mode --verbosity=verbose
      mv /project/*.snap /out/
    '
  ls -l "$OUT"
}

check() {
  local snapfile
  snapfile=$(ls -t "$OUT"/kodare_*.snap | head -1)
  fetch_snap core24
  rm -rf "$WORK/check"
  mkdir -p "$WORK/check/kodare"
  unsquashfs -q -no-xattrs -d "$WORK/check/kodare/x1" "$snapfile" >/dev/null
  ln -sfn x1 "$WORK/check/kodare/current"
  podman run --rm --name kodare-snap-check --shm-size=1g \
    -v "$OUT:/out:z" \
    -v "$WORK/root/snap/core24:/snap/core24:ro,z" \
    -v "$WORK/check/kodare:/snap/kodare:ro,z" \
    -v "$repo/snap/check-snap.sh:/check-snap.sh:ro,z" \
    -v "$repo/snap/fix-elf-notes.py:/fix-elf-notes.py:ro,z" \
    "$IMAGE" bash /check-snap.sh "$(dpkg_triplet)" "${1:-}"
}

dpkg_triplet() { case $arch in amd64) echo x86_64-linux-gnu ;; arm64) echo aarch64-linux-gnu ;; esac; }

case "${1:-}" in
  pack) pack ;;
  check) check ;;
  run) check run ;;
  clean)
    podman rm -f kodare-snap-pack kodare-snap-check >/dev/null 2>&1 || true
    # Files the container's root made may belong to mapped user IDs.
    if [ -d "$WORK" ]; then
      podman unshare find "$WORK" -mindepth 1 -maxdepth 1 ! -name out -exec rm -rf {} +
    fi
    ;;
  *)
    echo "usage: snap/pack-in-container.sh pack|check|run|clean" >&2
    exit 2
    ;;
esac
