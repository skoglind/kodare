#!/usr/bin/env bash
# Kodare's own typing (Rust) against a real Claude Code and the fake API:
#
#   tests/claude-compat/typing.sh [<claude>]
#
# In a box of bubblewrap's: no network but loopback, an empty home and an empty environment, so that neither the real API
# nor the user's Claude Code can be reached. About a minute.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
claude=$(readlink -f "${1:-$HOME/.local/bin/claude}")
cd "$root/src-tauri"
test=$(cargo test --workspace -j 4 --test timed --no-run --message-format=json 2>/dev/null |
  python3 -c 'import json,sys
for l in sys.stdin:
    d = json.loads(l)
    if d.get("executable") and d.get("target", {}).get("name") == "timed": print(d["executable"])')
target=${CARGO_TARGET_DIR:-$PWD/target}/debug
bwrap --unshare-all --die-with-parent --ro-bind /usr /usr --ro-bind /etc /etc \
  --symlink usr/bin /bin --symlink usr/lib /lib --symlink usr/lib64 /lib64 --symlink usr/sbin /sbin \
  --proc /proc --dev /dev --tmpfs /tmp --tmpfs /run --tmpfs /home --dir /box/bin --dir /box/project --dir /run/user \
  --ro-bind "$claude" /box/bin/claude --ro-bind "$test" /box/timed --ro-bind "$here/fakeapi.py" /box/fakeapi.py \
  --ro-bind "$here/elicit_mcp.py" /box/elicit_mcp.py \
  --ro-bind "$target/kodare-statusline" /box/kodare-statusline \
  --clearenv --setenv HOME /home/box --setenv PATH /box/bin:/usr/bin:/bin --setenv LANG C.UTF-8 --setenv TERM xterm-256color \
  --setenv XDG_RUNTIME_DIR /run/user/box --setenv DISABLE_AUTOUPDATER 1 \
  --setenv CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC 1 \
  --setenv ANTHROPIC_BASE_URL http://127.0.0.1:18765 --setenv ANTHROPIC_API_KEY fake-key-for-the-compat-test \
  --setenv TEST_CLAUDE_FOLDER /box/project --setenv TEST_CLAUDE_HOOK /box/kodare-statusline \
  --setenv TEST_CLAUDE_ASKED /tmp/asked.log --chdir /box/project \
  /usr/bin/bash -euc '
    mkdir -p /home/box
    install -d -m 700 /run/user/box
    echo "{\"hasCompletedOnboarding\":true,\"theme\":\"dark\",\"numStartups\":5,\"customApiKeyResponses\":{\"approved\":[\"-for-the-compat-test\"],\"rejected\":[]}}" > /home/box/.claude.json
    claude --version
    python3 -I /box/fakeapi.py 18765 /tmp/asked.log &
    sleep 1
    /box/timed --ignored --test-threads=1 real_claude'
