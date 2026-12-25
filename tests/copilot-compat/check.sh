#!/usr/bin/env bash
# What Kodare takes for granted of Copilot CLI, against a real one and a made-up model, for each new version:
#
#   tests/copilot-compat/check.sh <copilot>
#
# <copilot>: the program itself (`copilot` in npm's package @github/copilot-linux-x64), not the script that starts it. In a box
# (agent-compat/box.sh), without an account. A few minutes. All "ok": the version is as Kodare expects; else Kodare must be
# changed for it, or say what does not work.
here=$(cd "$(dirname "$0")" && pwd)
rules=$here/../../src-tauri/crates/kodare-terminals/src/pty/claude_input/rules.json
exec "$here/../agent-compat/box.sh" copilot "${1:?the program}" "$here" --ro-bind "$(readlink -f "$rules")" /box/rules.json
