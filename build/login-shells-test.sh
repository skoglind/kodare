#!/usr/bin/env bash
# zsh and fish as the login shell, in a container:
#
#   build/login-shells-test.sh
#
# Builds the integration tests src-tauri/tests/timed/login_shells.rs on this machine and runs them as a plain user in a clean
# Fedora container (the image build/install-test.sh pins for fedora-45-rpm) with zsh and fish installed. The libraries the
# test binary links are installed by their sonames, as `ldd` names them. Needs podman or docker
# (CONTAINER_ENGINE=docker|podman chooses) and network access in the container. The image stays pulled:
# `podman rmi <image>` removes it.
set -euo pipefail

image="docker.io/library/fedora:45@sha256:a7d72ba2745b100a3351087472e5ee7b2450af7cf331e7673007e3817612839c"
repo="$(cd "$(dirname "$0")/.." && pwd)"

engine=${CONTAINER_ENGINE:-}
if [ -z "$engine" ]; then
  if command -v podman >/dev/null; then engine=podman; elif command -v docker >/dev/null; then engine=docker; fi
fi
[ -n "$engine" ] && command -v "$engine" >/dev/null || { echo "login-shells-test: neither podman nor docker found" >&2; exit 1; }

echo "--- building the tests (cargo test --test timed --no-run)"
bin=$(cd "$repo/src-tauri" && cargo test --test timed --no-run 2>&1 | tee /dev/stderr |
  sed -nE 's/^ *Executable tests\/timed\/main\.rs \((.*)\)$/\1/p' | tail -1)
[ -n "$bin" ] || { echo "login-shells-test: no test binary from cargo" >&2; exit 1; }
case "$bin" in /*) ;; *) bin="$repo/src-tauri/$bin" ;; esac

# Inside the container, as root: the shells, the binary's libraries, then the tests as a plain user.
# shellcheck disable=SC2016
script='
set -euo pipefail
dnf -y -q install zsh fish util-linux
missing=$(ldd /t/timed | sed -nE "s/^\s*(\S+) => not found$/\1()(64bit)/p" | sort -u)
[ -z "$missing" ] || dnf -y -q install $missing
still=$(ldd /t/timed | grep "not found" || true)
[ -z "$still" ] || { echo "FAIL: libraries still missing: $still" >&2; exit 1; }
echo "--- $(zsh --version); $(fish --version)"
useradd -m tester
cd /tmp
runuser -u tester -- env KODARE_TEST_SHELLS="/usr/bin/zsh /usr/bin/fish" /t/timed login_shells:: --test-threads=1
'
echo "--- running them in ${image%@*} with zsh and fish"
"$engine" run --rm --security-opt label=disable -v "$bin:/t/timed:ro" "$image" bash -c "$script"
