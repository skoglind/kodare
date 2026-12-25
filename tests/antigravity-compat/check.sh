#!/usr/bin/env bash
# What Kodare takes for granted of Antigravity CLI, against a real one and a made-up model, for each new version:
#
#   tests/antigravity-compat/check.sh <agy> [<kodare-statusline>]
#
# <agy>: the program itself (`antigravity` in the archive of a release). In a box (agent-compat/box.sh), without an account. A
# minute or two. All "ok": the version is as Kodare expects; else Kodare must be changed for it, or say what does not work. With
# Kodare's own hook program as well (src-tauri/target/debug/kodare-statusline) that is tried too.
here=$(cd "$(dirname "$0")" && pwd)
rules=$here/../../src-tauri/crates/kodare-terminals/src/pty/claude_input/rules.json
more=(--ro-bind "$(readlink -f "$rules")" /box/rules.json)
[ -z "${2:-}" ] || more+=(--ro-bind "$(readlink -f "$2")" /box/kodare-statusline)
exec "$here/../agent-compat/box.sh" agy "${1:?the program}" "$here" "${more[@]}"
