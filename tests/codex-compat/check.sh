#!/usr/bin/env bash
# What Kodare takes for granted of Codex, against a real one and a made-up API, for each new version:
#
#   tests/codex-compat/check.sh <codex>
#
# <codex>: the program itself, not npm's script that starts it. In a box (agent-compat/box.sh). A few minutes. All "ok": the
# version is as Kodare expects; else Kodare must be changed for it, or say what does not work.
here=$(cd "$(dirname "$0")" && pwd)
exec "$here/../agent-compat/box.sh" codex "${1:?the program}" "$here" --setenv OPENSSL_CONF /dev/null
