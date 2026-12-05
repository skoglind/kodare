"""Drives `claude` in a PTY with a fresh HOME (never logged in) and records the screen and the hooks that fire.

The Claude Code compatibility run's harness (T-INV-31, `.kodare/workspace/quality/claude-code-compat-2026-11-30.md`). It
never uses the user's account: HOME, CLAUDE_CONFIG_DIR and XDG_* point into <run-dir>, CLAUDE*/KODARE*/ANTHROPIC*
are dropped. To reach the REPL without a login or a model, run the local fake API first and pass it:

    python3 -I fakeapi.py 18765 /tmp/fakeapi.log &
    DRIVE_ENV='{"ANTHROPIC_BASE_URL":"http://127.0.0.1:18765","ANTHROPIC_API_KEY":"fake-key-for-the-compat-test"}' \\
    DRIVE_ARGS='["--permission-mode","default"]' \\
    python3 -I drive.py <run-dir> ~/.local/bin/claude 1 '\\x1b[B' '\\r' 'WAIT:2' 'DOBASH' '\\r' 'WAIT:4'

(Down + Enter answers the folder-trust question with "Yes"; the fake's keywords are in fakeapi.py.) Each key (Python
escapes allowed) is sent after the previous step, "WAIT:<s>" waits; the raw output after each step is
<run-dir>/raw-<n>.bin (render.py prints its screen), the hooks fired are <run-dir>/hooks.jsonl (hooklog.py).
KODARE_HOOK=<path to kodare-statusline> also registers Kodare's own hook with a runtime folder like Kodare's
(<run-dir>/rt/kodare/pty/compat-test.state.json).
"""
import json, os, pty, select, sys, time, signal

run, claude, total = sys.argv[1], sys.argv[2], float(sys.argv[3])
keys = sys.argv[4:]
home = os.path.join(run, "home")
proj = os.path.join(run, "proj")
os.makedirs(home, exist_ok=True)
os.makedirs(proj, exist_ok=True)
hooklog = os.path.join(run, "hooks.jsonl")
os.makedirs(os.path.join(home, ".claude"), exist_ok=True)
seed = os.path.join(home, ".claude", ".claude.json")
if not os.path.exists(seed):
    with open(seed, "w") as f:
        json.dump({"hasCompletedOnboarding": True, "theme": "dark", "numStartups": 5,
                   "customApiKeyResponses": {"approved": ["-for-the-compat-test"], "rejected": []}}, f)
here = os.path.dirname(os.path.abspath(__file__))
events = ["SessionStart", "UserPromptSubmit", "PreToolUse", "PermissionRequest", "PermissionDenied", "PostToolUse",
          "PostToolUseFailure", "Notification", "Elicitation", "ElicitationResult", "Stop", "StopFailure",
          "SessionEnd", "Setup", "PreCompact", "PostCompact"]
cmd = f"python3 -I {here}/hooklog.py"
settings = os.path.join(run, "settings.json")
if os.environ.get("KODARE_HOOK"):
    # Kodare's own hook binary, as Kodare registers it: a runtime folder with the terminal's settings file.
    rt = os.path.join(run, "rt")
    os.makedirs(os.path.join(rt, "kodare", "pty"), mode=0o700, exist_ok=True)
    os.chmod(rt, 0o700); os.chmod(os.path.join(rt, "kodare"), 0o700); os.chmod(os.path.join(rt, "kodare", "pty"), 0o700)
    settings = os.path.join(rt, "kodare", "pty", "compat-test.settings.json")
    os.environ["XDG_RUNTIME_DIR"] = rt
    kcmd = os.environ["KODARE_HOOK"] + " hook"
    kevents = ["SessionStart", "UserPromptSubmit", "PreToolUse", "PermissionRequest", "PermissionDenied",
               "PostToolUse", "PostToolUseFailure", "Notification", "Elicitation", "ElicitationResult", "Stop",
               "StopFailure", "SessionEnd"]
    with open(settings, "w") as f:
        json.dump({"hooks": {e: [{"hooks": [{"type": "command", "command": c, "timeout": 2} for c in (kcmd, cmd)]}]
                             for e in kevents}}, f)
    os.chmod(settings, 0o600)
else:
    with open(settings, "w") as f:
        json.dump({"hooks": {e: [{"hooks": [{"type": "command", "command": cmd, "timeout": 2}]}] for e in events}}, f)

env = {k: v for k, v in os.environ.items()
       if not k.startswith("CLAUDE") and not k.startswith("KODARE") and not k.startswith("ANTHROPIC")}
env.update({"HOME": home, "CLAUDE_CONFIG_DIR": os.path.join(home, ".claude"), "XDG_CONFIG_HOME": os.path.join(home, ".config"),
            "XDG_CACHE_HOME": os.path.join(home, ".cache"), "XDG_DATA_HOME": os.path.join(home, ".local/share"),
            "XDG_STATE_HOME": os.path.join(home, ".local/state"), "TERM": "xterm-256color", "COLUMNS": "120",
            "LINES": "40", "HOOKLOG": hooklog, "KODARE_PTY_ID": "compat-test",
            "DISABLE_AUTOUPDATER": "1", "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "1"})
env.update(json.loads(os.environ.get("DRIVE_ENV", "{}")))
extra = json.loads(os.environ.get("DRIVE_ARGS", "[]"))

pid, fd = pty.fork()
if pid == 0:
    os.chdir(proj)
    import fcntl, termios, struct
    os.execve(claude, [claude, "--settings", settings] + extra, env)

import fcntl, termios, struct
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", 40, 120, 0, 0))
buf = bytearray()


def pump(sec):
    end = time.time() + sec
    while time.time() < end:
        r, _, _ = select.select([fd], [], [], 0.1)
        if r:
            try:
                d = os.read(fd, 65536)
            except OSError:
                return False
            if not d:
                return False
            buf.extend(d)
            # answer cursor position requests so the TUI does not stall
            if b"\x1b[6n" in d:
                os.write(fd, b"\x1b[1;1R")
    return True


def dump(n):
    with open(os.path.join(run, f"raw-{n}.bin"), "wb") as f:
        f.write(bytes(buf))


alive = pump(6)
dump(0)
for i, k in enumerate(keys, 1):
    if k.startswith("WAIT:"):
        alive = pump(float(k[5:]))
    else:
        os.write(fd, k.encode().decode("unicode_escape").encode())
        alive = pump(3)
    dump(i)
    if not alive:
        break
pump(max(0.0, total))
dump("end")
try:
    os.kill(pid, signal.SIGHUP)
except ProcessLookupError:
    pass
pump(2)
dump("final")
print("pid", pid)
