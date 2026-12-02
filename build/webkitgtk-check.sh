#!/usr/bin/env bash
# The AppImage's own WebKitGTK against Ubuntu 22.04's (T-INV-28, SEC-03, D-199): the RPM and the .deb use the
# distribution's WebKitGTK, which the system's updates keep current, but the AppImage carries the WebKitGTK of the
# Ubuntu 22.04 it was built on until the next Kodare release rebuilds it. Ubuntu 22.04 takes new WebKitGTK versions
# only as security updates, so a bundled version older than Ubuntu 22.04's newest means the AppImage misses a security
# fix, and SECURITY.md's rule asks for a release within 7 days.
#
#   build/webkitgtk-check.sh [--fail-if-older] [--bundled <version>] [--ubuntu <version>] [<AppImage | squashfs-root>]
#
#   build/webkitgtk-check.sh release-assets/kodare-x86_64.AppImage                 (the release build: prints both)
#   build/webkitgtk-check.sh --fail-if-older kodare-x86_64.AppImage                (the daily check of the release)
#
# The bundled version is read from the AppImage's libjavascriptcoregtk-4.1 (jsc_get_{major,minor,micro}_version, with
# python3's ctypes; JavaScriptCore is built from the same WebKitGTK source and has its version). The AppImage is
# extracted with its own runtime (no FUSE). Ubuntu 22.04's version is the apt candidate of libjavascriptcoregtk-4.1-0,
# so the script runs on Ubuntu 22.04 after `apt-get update` (the release build's container). --bundled and --ubuntu
# give a version instead (upstream form, 2.50.4, or Ubuntu's, 2.50.4-0ubuntu0.22.04.1); only the upstream versions are
# compared.
#
# Prints both versions; when the bundled one is older, a GitHub warning (and the job summary, in Actions). Exit 0,
# or 1 with --fail-if-older when it is older; 2 on a usage error or when a version cannot be read.
set -euo pipefail

usage() {
  echo "usage: build/webkitgtk-check.sh [--fail-if-older] [--bundled <version>] [--ubuntu <version>] [<AppImage | squashfs-root>]" >&2
  exit 2
}
fail_if_older=0
bundled=""
ubuntu=""
appimage=""
while [ $# -gt 0 ]; do
  case "$1" in
    --fail-if-older) fail_if_older=1 ;;
    --bundled) bundled=${2:-}; [ -n "$bundled" ] || usage; shift ;;
    --ubuntu) ubuntu=${2:-}; [ -n "$ubuntu" ] || usage; shift ;;
    -*) usage ;;
    *) [ -z "$appimage" ] || usage; appimage=$1 ;;
  esac
  shift
done
[ -n "$bundled" ] || [ -n "$appimage" ] || usage

# 2:2.50.4-0ubuntu0.22.04.1 -> 2.50.4
upstream() { sed -E 's/^[0-9]+://; s/-[^-]*$//' <<<"$1"; }

if [ -z "$bundled" ]; then
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  if [ -d "$appimage" ]; then
    root=$appimage
  else
    [ -f "$appimage" ] || { echo "webkitgtk-check: no such file: $appimage" >&2; exit 2; }
    abs=$(realpath "$appimage")
    (cd "$tmp" && "$abs" --appimage-extract >/dev/null) || { echo "webkitgtk-check: $appimage did not extract" >&2; exit 2; }
    root=$tmp/squashfs-root
  fi
  jsc=$(find "$root" -name 'libjavascriptcoregtk-4.1.so*' -type f | sort | head -n 1)
  [ -n "$jsc" ] || { echo "webkitgtk-check: no libjavascriptcoregtk-4.1 in $appimage" >&2; exit 2; }
  command -v python3 >/dev/null || { echo "webkitgtk-check: python3 is missing" >&2; exit 2; }
  # Loaded with the AppImage's own libraries first, as AppRun runs Kodare.
  bundled=$(LD_LIBRARY_PATH="$(dirname "$jsc")" python3 -c '
import ctypes, sys
lib = ctypes.CDLL(sys.argv[1])
print("%d.%d.%d" % (lib.jsc_get_major_version(), lib.jsc_get_minor_version(), lib.jsc_get_micro_version()))
' "$jsc") || { echo "webkitgtk-check: could not read the version of $jsc" >&2; exit 2; }
fi

ubuntu_package=""
if [ -z "$ubuntu" ]; then
  # shellcheck source=/dev/null
  . /etc/os-release
  if [ "${ID:-}" != ubuntu ] || [ "${VERSION_ID:-}" != 22.04 ]; then
    echo "webkitgtk-check: Ubuntu 22.04's version comes from apt there; here give it with --ubuntu <version>" >&2
    exit 2
  fi
  ubuntu_package=$(apt-cache policy libjavascriptcoregtk-4.1-0 | awk '$1 == "Candidate:" { print $2 }')
  [ -n "$ubuntu_package" ] && [ "$ubuntu_package" != "(none)" ] ||
    { echo "webkitgtk-check: apt knows no libjavascriptcoregtk-4.1-0 (run apt-get update first)" >&2; exit 2; }
  ubuntu=$ubuntu_package
fi

b=$(upstream "$bundled")
u=$(upstream "$ubuntu")
for v in "$b" "$u"; do
  [[ "$v" =~ ^[0-9]+(\.[0-9]+)+$ ]] || { echo "webkitgtk-check: not a version: $v" >&2; exit 2; }
done
echo "WebKitGTK: the AppImage bundles $b; Ubuntu 22.04 has $u${ubuntu_package:+ (libjavascriptcoregtk-4.1-0 $ubuntu_package)}"

if [ "$b" != "$u" ] && [ "$(printf '%s\n%s\n' "$b" "$u" | sort -V | head -n 1)" = "$b" ]; then
  message="The AppImage bundles WebKitGTK $b, older than Ubuntu 22.04's $u (a security update): release a rebuilt AppImage within 7 days (SECURITY.md, Dependencies)."
  echo "::warning title=AppImage WebKitGTK::$message"
  if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then echo "**$message**" >>"$GITHUB_STEP_SUMMARY"; fi
  [ "$fail_if_older" = 0 ] || exit 1
else
  echo "  up to date"
fi
