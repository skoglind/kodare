#!/usr/bin/env bash
# box.sh <name> <program> <folder> [<more for bwrap>…]: runs <folder>/check.py with the program as <name>, in a box of
# bubblewrap's: no network but loopback, an empty home and an empty environment, so that neither a real API nor the user's own
# agent can be reached.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
name=$1 program=$(readlink -f "$2") folder=$3
etc=()
for file in ld.so.cache alternatives passwd pki ssl; do etc+=(--ro-bind-try "/etc/$file" "/etc/$file"); done
exec bwrap --unshare-all --die-with-parent --new-session --ro-bind /usr /usr "${etc[@]}" \
  --symlink usr/bin /bin --symlink usr/lib /lib --symlink usr/lib64 /lib64 --symlink usr/sbin /sbin \
  --proc /proc --dev /dev --tmpfs /tmp --tmpfs /run --tmpfs /home --dir /home/box --dir /box/bin --dir /box/project \
  --ro-bind "$program" "/box/bin/$name" --ro-bind "$here" /box/agent-compat --ro-bind "$folder" /box/compat \
  --clearenv --setenv HOME /home/box --setenv PATH /box/bin:/usr/bin:/bin --setenv LANG C.UTF-8 --setenv TERM xterm-256color \
  "${@:4}" --chdir /box/project /usr/bin/python3 -I /box/compat/check.py
