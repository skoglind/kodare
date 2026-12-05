#!/usr/bin/env bash
# Kodare's version, YY.Q.BBBB (T-UI-03, D-153), derived from git: the same on every machine and in CI, no commits.
#
#   YY    the two-digit year of the commit's committer date, in UTC
#   Q     the quarter (1-4) of that date
#   BBBB  the build number: the number of commits from the project's start up to and including the commit, shown
#         with four digits (0307); past 9999 it simply grows (10000)
#
#   build/version.sh            the package version, semver without leading zeros: 26.4.307 (the Tauri config's
#                               version at build time, the RPM / deb versions, release tags v26.4.307)
#   build/version.sh display    the version as the app shows it: 26.4.0307
#   build/version.sh build      the build number: 307
#
# A tree exported for publication has no history of its own to count: the export writes the version of the commit it
# was made from to build/version-pin, and that file, when present, is the version (it is never committed in the
# working repository). Without it, this fails (exit 1) outside a git checkout and in a shallow clone, where the
# count would be wrong.
set -euo pipefail

# The history before 2026-11-27 was squashed into this repository's root commit (4b9b5af): the old main branch had
# 256 commits (kept in a git bundle of 2026-11-27), now one. They still count: 256 old commits - 1 root commit that
# replaces them = 255 added to `git rev-list --count HEAD`. This is the only place the offset is kept.
HISTORY_OFFSET=255

repo="$(cd "$(dirname "$0")/.." && pwd)"
pin="$repo/build/version-pin"
g() { git -C "$repo" "$@"; }

if [ -f "$pin" ]; then
  # An empty pin (e.g. `build/version.sh >build/version-pin`, whose redirection creates the file first) is an error
  # with a message, not a silent exit of `read` at end of file.
  IFS=. read -r yy quarter build <"$pin" || true
  if ! [[ "$yy" =~ ^[0-9]+$ && "$quarter" =~ ^[1-4]$ && "$build" =~ ^[0-9]+$ ]]; then
    echo "version: $pin does not hold a version YY.Q.B" >&2
    exit 1
  fi
else
  if ! g rev-parse --verify -q HEAD >/dev/null 2>&1; then
    echo "version: not a git checkout with commits" >&2
    exit 1
  fi
  if [ "$(g rev-parse --is-shallow-repository)" = true ]; then
    echo "version: a shallow clone cannot count the commits (fetch the full history, e.g. fetch-depth: 0)" >&2
    exit 1
  fi
  build=$(($(g rev-list --count HEAD) + HISTORY_OFFSET))
  read -r yy month < <(TZ=UTC0 g log -1 --format=%cd --date=format-local:'%y %m' HEAD)
  quarter=$(((10#$month + 2) / 3))
fi
yy=$((10#$yy))
quarter=$((10#$quarter))
build=$((10#$build))

case "${1:-}" in
  "") echo "$yy.$quarter.$build" ;;
  display) printf '%02d.%d.%04d\n' "$yy" "$quarter" "$build" ;;
  build) echo "$build" ;;
  *)
    echo "usage: build/version.sh [display|build]" >&2
    exit 2
    ;;
esac
