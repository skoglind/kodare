"""Runs the same sessions with two versions of Claude Code and says where Kodare's hooks and states differ.

    python3 -I compare.py <kodare-statusline> <old claude> <new claude> [<session>...]

Each session has a box of its own (bubblewrap): no network but loopback, an empty home and an empty environment, so that
neither the real API nor the user's Claude Code can be reached. Kodare's hooks are registered as Kodare does (drive.py).
Compared: the events in order with the fields Kodare reads, and the states its hook wrote. What differs is run once more,
as two events of the same moment can change places. About five minutes; <out> keeps the screens (agent-compat/screen.py).
"""
import concurrent.futures, json, os, subprocess, sys, tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
AT_ONCE = 6
UP, DOWN, ENTER, ESC, CTRL_C, SHIFT_TAB = r"\x1b[A", r"\x1b[B", r"\r", r"\x1b", r"\x03", r"\x1b[Z"
FORM = ["--allowedTools", "mcp__elicit__ask", "--mcp-config",
        json.dumps({"mcpServers": {"elicit": {"command": "python3", "args": ["-I", "/box/compat/elicit_mcp.py"]}}})]


# Else the hook did nothing, in both versions alike.
SHOWS = {"the rules' model for an agent": "an agent on claude-haiku", "agents refused": "no agent",
         "a heavy command waits": "waited"}
GB = 1 << 30
LIMITS = {"version": 1, "enforce": True, "maxAgents": None, "noNewAgents": False, "agentsFinish": False,
          "noNewTask": False, "mainStops": False, "because": []}


def say(text, wait=3):
    return [text, ENTER, f"WAIT:{wait}"]


# The keys after the question about the folder, and the arguments beside the permission mode.
SESSIONS = {
    "prompt and tool, yes": (say("hello") + say("DOBASH") + [ENTER, "WAIT:3"], []),
    "a question that stands": (say("DOBASH", 9), []),
    "tool, no": (say("DOBASH") + [ESC, "WAIT:2"], []),
    "tool, always": (say("DOBASH") + [DOWN, ENTER, "WAIT:3"], []),
    "a tool that fails": (say("DOFALSE") + [ENTER, "WAIT:3"], []),
    "stopped in an answer": (say("DOLONG", 0) + [ESC, "WAIT:3"], []),
    "stopped in a command": (say("DOSLEEP") + [ENTER, "WAIT:2", ESC, "WAIT:3"], []),
    "question tool, answered": (say("DOASK") + [ENTER, "WAIT:3"], []),
    "question tool, left": (say("DOASK") + [ESC, "WAIT:3"], []),
    "ctrl+c at a question": (say("DOBASH") + [CTRL_C, "WAIT:3"], []),
    "a plan": (say("DOPLAN", 4) + [ESC, "WAIT:3"], ["--permission-mode", "plan"]),
    "a form": (say("DOMCP", 4) + ["blue", DOWN, ENTER, "WAIT:3"], FORM),
    "a form, left": (say("DOMCP", 4) + [ESC, "WAIT:3"], FORM),
    "an agent": (say("DOAGENT", 6), []),
    "an agent that crashes": (say("DOCRASH", 6), []),
    "in the background": (say("DOBG") + [ENTER, "WAIT:9"], []),
    "a schedule": (say("DOCRON", 4) + [ENTER, "WAIT:3"], []),
    "a wake-up": (say("DOWAKE", 4) + [ENTER, "WAIT:3"], []),
    "clear and compact": (say("hello") + say("/compact", 5) + say("/clear", 4) + say("hello"), []),
    "a command of the user's": (["!", "true", ENTER, "WAIT:4"], []),
    "a prompt while it answers": (say("DOLONG", 0) + say("another", 9), []),
    "model": (say("hello") + say("/model sonnet", 4), []),
    "exit": (say("hello") + say("/exit", 3), []),
    "the rules' model for an agent": (say("DOAGENT", 6), []),
    "agents refused": (say("DOAGENT", 6), []),
    "a heavy command waits": (say("DOHEAVY", 3) + ["WAIT:12", ENTER, "WAIT:3"], []),
}
# Files of Kodare's that the hooks read. `heavy.json`: room comes after some seconds.
FILES = {
    "the rules' model for an agent": {"pty/compat-test.limits.json": {**LIMITS, "agents": {"model": "haiku", "effort": "low"}}},
    "agents refused": {"pty/compat-test.limits.json": {**LIMITS, "noNewAgents": True, "because": [["fiveHour", 95, None]]}},
    "a heavy command waits": {"heavy.json": {"version": 1, "running": 8 * GB, "costs": {"make": 4 * GB}}},
}

INSIDE = r"""
mkdir -p /out/run /home/box
python3 -I /box/compat/fakeapi.py 18765 /out/api.log &
python3 -I - <<'P' &
import json, os, time
last, start, rt = None, time.time(), "/out/run/rt/kodare"
for part in ("rt", "rt/kodare", "rt/kodare/pty"):
    os.mkdir("/out/run/" + part, 0o700)
files = json.loads(os.environ["FILES"])
def put(name, value):
    with os.fdopen(os.open(f"{rt}/{name}.new", os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w") as f:
        json.dump(value, f)
    os.replace(f"{rt}/{name}.new", f"{rt}/{name}")
for name, value in files.items():
    put(name, value)
while True:
    if "heavy.json" in files:
        left = 0 if time.time() - start < 28 else 64 << 30
        put("heavy.json", {**files["heavy.json"], "at": int(time.time() * 1000), "left": left})
    try:
        now = json.load(open("/out/run/rt/kodare/pty/compat-test.state.json"))
        now = [now.get("state"), now.get("event")]
    except (OSError, ValueError):
        now = None
    if now and now != last:
        with open("/out/states.jsonl", "a") as f:
            f.write(json.dumps(now) + "\n")
        last = now
    time.sleep(0.02)
P
sleep 1
python3 -I /box/compat/drive.py /out/run /box/bin/claude 1 "$@"
"""


def box(claude, out, session):
    keys, arguments = SESSIONS[session]
    mode = [] if "--permission-mode" in arguments else ["--permission-mode", "default"]
    api = {"ANTHROPIC_BASE_URL": "http://127.0.0.1:18765", "ANTHROPIC_API_KEY": "fake-key-for-the-compat-test"}
    env = {"HOME": "/home/box", "PATH": "/box/bin:/usr/bin:/bin", "LANG": "C.UTF-8", "TERM": "xterm-256color",
           "KODARE_HOOK": "/box/kodare-statusline", "FILES": json.dumps(FILES.get(session, {})), "DRIVE_ENV": json.dumps(api), "DRIVE_ARGS": json.dumps(mode + arguments)}
    os.makedirs(out)
    command = ["bwrap", "--unshare-all", "--die-with-parent", "--ro-bind", "/usr", "/usr", "--ro-bind", "/etc", "/etc",
               "--symlink", "usr/bin", "/bin", "--symlink", "usr/lib", "/lib", "--symlink", "usr/lib64", "/lib64",
               "--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp", "--tmpfs", "/run", "--tmpfs", "/home",
               "--dir", "/box/bin", "--ro-bind", os.path.realpath(claude), "/box/bin/claude", "--ro-bind", HERE, "/box/compat",
               "--ro-bind", os.path.realpath(sys.argv[1]), "/box/kodare-statusline", "--bind", out, "/out", "--clearenv"]
    for name, value in env.items():
        command += ["--setenv", name, value]
    command += ["/usr/bin/bash", "-c", INSIDE, "compat", DOWN, ENTER, "WAIT:2", *keys]
    with open(os.path.join(out, "log"), "w") as log:
        subprocess.run(command, stdout=log, stderr=log, stdin=subprocess.DEVNULL, timeout=180, check=False)


def lines(path):
    try:
        with open(path) as f:
            return [json.loads(line) for line in f]
    except FileNotFoundError:
        return []


def seen(out):
    events = []
    for line in lines(os.path.join(out, "run/hooks.jsonl")):
        e = line["ev"]
        words = [str(e.get("hook_event_name"))]
        for name in ("source", "reason", "via", "notification_type", "tool_name", "trigger", "error", "requested_model", "action"):
            if e.get(name) is not None:
                words.append(f"{name}={e[name]}")
        words += ["agent"] * bool(e.get("agent_id"))
        words += [f"{n}={len(e[n])}" for n in ("background_tasks", "session_crons") if e.get(n)]
        events.append(" ".join(words))
    states = [f"{state} ({event})" for state, event in lines(os.path.join(out, "states.jsonl"))]
    agents = {f"an agent on {a['model']}" for a in lines(os.path.join(out, "api.log")) if "SUBAGENT" in a["head"]}
    times = {}
    for line in lines(os.path.join(out, "run/hooks.jsonl")):
        times.setdefault(line["ev"].get("hook_event_name"), line["t"])
    # The hook that waits holds the question back.
    waited = times.get("PermissionRequest", 0) - times.get("PreToolUse", 0) > 5
    return events, states + (sorted(agents) or ["no agent"]) + ["waited"] * waited


def main():
    versions = {"old": sys.argv[2], "new": sys.argv[3]}
    wanted = sys.argv[4:] or list(SESSIONS)
    out = tempfile.mkdtemp(prefix="claude-compat-")
    print("out:", out, flush=True)
    for turn in (1, 2):
        todo = [(name, which) for name in wanted for which in versions]
        with concurrent.futures.ThreadPoolExecutor(AT_ONCE) as pool:
            place = lambda name, which: os.path.join(out, f"{name}-{which}-{turn}".replace(" ", "_"))
            list(pool.map(lambda t: box(versions[t[1]], place(*t), t[0]), todo))
        differ = []
        for name in wanted:
            old, new = (seen(place(name, which)) for which in versions)
            if not old[0]:
                print(f"NOTHING SEEN  {name}")
            elif name in SHOWS and SHOWS[name] not in " ".join(new[1]):
                print(f"NO EFFECT  {name}: {' > '.join(new[1])}")
            elif old == new or (turn == 2 and [sorted(e) for e in (old[0], new[0])] == [sorted(new[0])] * 2 and old[1] == new[1]):
                order = "" if old == new else " in another order"
                print(f"same{order}  {name}: {len(old[0])} events, {' > '.join(old[1])}")
                continue
            differ.append(name)
            if turn == 2 and old != new:
                print(f"DIFFERS  {name}")
                for what, a, b in (("events", old[0], new[0]), ("states", old[1], new[1])):
                    if a != b:
                        print(f"  old {what}: " + "\n    ".join(["", *a]) + f"\n  new {what}: " + "\n    ".join(["", *b]))
        wanted = differ
        if not differ:
            break
    sys.exit(bool(wanted))


main()
