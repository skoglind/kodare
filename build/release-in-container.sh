#!/usr/bin/env bash
# Builds the release packages the way the release workflow does (TASK-000091, for TASK-000049), on this machine: in
# the same pinned ubuntu:22.04 container (podman, no sudo), with the Node.js of the workflow and the Rust of
# rust-toolchain.toml, so the AppImage and the .deb carry Ubuntu 22.04's libraries and glibc floor — a build on the
# Fedora host links Fedora's newer glibc and does not start on Ubuntu 24.04.
#
#   build/release-in-container.sh [--bundles appimage,deb,rpm] <out dir>
#
# The committed HEAD is built (a clone with the full history: build/version.sh counts commits), not the working
# tree. Downloads (rustup, Node.js, crates, npm packages) go to the podman volumes kodare-release-cache-*, kept for the
# next run; `podman volume rm` them to start clean. The host's AppImage tool cache (~/.cache/tauri) is copied in, so
# the pinned tools this machine has are used (their SHA-256 is checked again). Tools missing there are downloaded inside
# the container: the two from the private build-tools release need BUILD_TOOLS_TOKEN in the environment (handed to the
# container by name, so it is on no command line; BUILD_TOOLS_REPOSITORY defaults to the `origin` remote's repository),
# or a tool directory seeded as build/appimage-tools.sh says (TASK-000120).
set -euo pipefail

bundles=appimage,deb,rpm
if [ "${1:-}" = "--bundles" ]; then
  bundles=${2:?}
  shift 2
fi
out=${1:?usage: release-in-container.sh [--bundles …] <out dir>}
repo=$(cd "$(dirname "$0")/.." && pwd)
mkdir -p "$out"
out=$(cd "$out" && pwd)

image=$(sed -n 's/^ *image: \(ubuntu:22.04@sha256:[0-9a-f]*\)$/\1/p' "$repo/.github/workflows/release.yml" | head -1)
node=$(sed -n 's/^ *NODE_VERSION: \(.*\)$/\1/p' "$repo/.github/workflows/release.yml" | head -1)
rust=$(sed -n 's/^channel = "\(.*\)"$/\1/p' "$repo/rust-toolchain.toml")
[ -n "$image" ] && [ -n "$node" ] && [ -n "$rust" ] || {
  echo "release-in-container.sh: could not read the image, Node.js or Rust version" >&2
  exit 1
}
# Node.js for the host architecture: the pinned image is a multi-architecture index, so podman runs the arm64 image on
# an aarch64 host (the Asahi machine) and the packages are aarch64 ones (TASK-000119).
case "$(uname -m)" in
  x86_64) nodearch=x64 ;;
  aarch64) nodearch=arm64 ;;
  *)
    echo "release-in-container.sh: unsupported architecture $(uname -m)" >&2
    exit 1
    ;;
esac
echo "Building $(git -C "$repo" rev-parse --short HEAD) in $image (Node.js $node, Rust $rust) → $out"

# A worktree's .git names the repository's own .git folder outside it: that goes in too, at the same path, so the clone
# inside finds it.
common=$(git -C "$repo" rev-parse --path-format=absolute --git-common-dir)
gitdir=()
case "$common" in
  "$repo"/*) ;;
  *) gitdir=(-v "$common:$common:ro,z") ;;
esac
# The build-tools release (build/appimage-tools.sh): the token only by name (-e NAME passes the host's value).
tokens=()
if [ -n "${BUILD_TOOLS_TOKEN:-}" ]; then
  tokens=(-e BUILD_TOOLS_TOKEN)
  repo_name=${BUILD_TOOLS_REPOSITORY:-$(git -C "$repo" remote get-url origin 2>/dev/null |
    sed -nE 's#^(git@github\.com:|https://github\.com/|ssh://git@github\.com/)([^/]+/[^/]+)$#\2#p' | sed 's/\.git$//')}
  [ -n "$repo_name" ] && tokens+=(-e "BUILD_TOOLS_REPOSITORY=$repo_name")
fi
# The bind mount needs the folder (a machine that never built an AppImage has none).
mkdir -p "${XDG_CACHE_HOME:-$HOME/.cache}/tauri"
podman run --rm \
  -v "$repo:/src:ro,z" "${gitdir[@]}" -v "$out:/out:z" \
  -v "${XDG_CACHE_HOME:-$HOME/.cache}/tauri:/hostcache/tauri:ro,z" \
  -v kodare-release-cache-rustup:/root/.rustup -v kodare-release-cache-cargo:/root/.cargo \
  -v kodare-release-cache-node:/opt/node -v kodare-release-cache-npm:/root/.npm \
  -e DEBIAN_FRONTEND=noninteractive -e APPIMAGE_EXTRACT_AND_RUN=1 -e CARGO_BUILD_JOBS=4 \
  -e NODE="$node" -e NODEARCH="$nodearch" -e RUST="$rust" -e BUNDLES="$bundles" "${tokens[@]}" \
  "$image" bash -euo pipefail -c '
    apt-get update -qq
    apt-get install -y -qq libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev libdbus-1-dev pkg-config \
      build-essential ca-certificates curl wget file git rpm xz-utils zstd python3 >/dev/null
    if [ ! -x "/opt/node/node-v$NODE-linux-$NODEARCH/bin/node" ]; then
      curl -fsSL "https://nodejs.org/dist/v$NODE/node-v$NODE-linux-$NODEARCH.tar.xz" -o /tmp/node.tar.xz
      curl -fsSL "https://nodejs.org/dist/v$NODE/SHASUMS256.txt" | grep " node-v$NODE-linux-$NODEARCH.tar.xz\$" |
        sed "s|node-v.*|/tmp/node.tar.xz|" | sha256sum -c -
      tar -xJf /tmp/node.tar.xz -C /opt/node
    fi
    export PATH="/opt/node/node-v$NODE-linux-$NODEARCH/bin:/root/.cargo/bin:$PATH"
    if ! command -v rustup >/dev/null; then
      curl -fsSL https://sh.rustup.rs | sh -s -- -y --profile minimal --default-toolchain none >/dev/null
    fi
    rustup toolchain install "$RUST" --profile minimal >/dev/null
    # The AppImage tools this machine already checked (build/appimage-tools.sh verifies them again): a pinned
    # `continuous` file that upstream replaced is then still the reviewed one, not a refused download.
    mkdir -p /root/.cache/tauri && cp -n /hostcache/tauri/* /root/.cache/tauri/ 2>/dev/null || true
    git config --global --add safe.directory "*"
    git clone -q /src /build
    cd /build
    npm ci --ignore-scripts --no-audit --no-fund >/dev/null
    build/release.sh --bundles "$BUNDLES" --out /out
    build/glibc-floor.sh 2.34 src-tauri/target/release/kodare
  '
echo "release-in-container.sh: packages in $out"
