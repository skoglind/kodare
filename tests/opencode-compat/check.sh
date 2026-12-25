#!/usr/bin/env bash
# What Kodare takes for granted of opencode, against a real one and a made-up model, for each new version:
#
#   tests/opencode-compat/check.sh <opencode>
#
# <opencode>: the program itself (`bin/opencode` of npm's `@opencode/cli-linux-x64`), not npm's script that starts it. In a box
# (agent-compat/box.sh). A few minutes. All "ok": the version is as Kodare expects; else Kodare must be changed for it, or say
# what does not work.
here=$(cd "$(dirname "$0")" && pwd)
exec "$here/../agent-compat/box.sh" opencode "${1:?the program}" "$here"
