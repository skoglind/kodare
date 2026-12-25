"""What the checks of the agents share (`tests/*-compat/check.py`): one that runs in a terminal, with what it says of its state
(OSC 7501), and what its hooks logged (hooklog.py)."""
import fcntl
import json
import os
import pty
import re
import select
import signal
import struct
import subprocess
import sys
import termios
import time

HOOK = "exec python3 -I /box/agent-compat/hooklog.py"
TOLD = "Kodare: DEC-000012 answered"
WIDTH, HEIGHT = 110, 36
# What a terminal answers when it is asked.
ANSWERS = {
    b"\x1b]7501;?": b"\x1b]7501;?:states=idle,working,done,blocked,error:kinds=permission,question,auth\x1b\\",
    b"\x1b[6n": b"\x1b[1;1R",
    b"\x1b[c": b"\x1b[?62;22c",
    b"\x1b]10;?": b"\x1b]10;rgb:dddd/dddd/dddd\x1b\\",
    b"\x1b]11;?": b"\x1b]11;rgb:1111/1111/1111\x1b\\",
}
SAID = re.compile(rb"\x1b\]7501;(.*?)(?:\x07|\x1b\\)", re.S)
failed = []


def holds(what, it_does, seen=""):
    print(f"ok      {what}" if it_does else f"FAILED  {what}: {seen}", flush=True)
    if not it_does:
        failed.append(what)


def lines(path):
    try:
        with open(path) as file:
            return [json.loads(line) for line in file]
    except OSError:
        return []


def hooks(of=None):
    return [h for h in lines("/tmp/hooks.jsonl") if of in (None, h["hook_event_name"])]


def last(of):
    return (hooks(of) or [{}])[-1]


def answer(**by_event):
    """What the next hook of an event prints."""
    with open("/tmp/answer.json", "w") as file:
        json.dump(by_event, file)


def heard(text):
    """Whether the model was sent it."""
    return any(text in json.dumps(asked) for asked in lines("/tmp/api.jsonl"))


class Agent:
    """`states`: what it has said of itself; `said`: the last of it, with all its fields."""

    def __init__(self, name, *args, **env):
        self.out, self.states, self.said, self.status = b"", [], {}, None
        self.wrote = time.time()
        env = {**os.environ, "KODARE_PTY_ID": "t-1", "KODARE_HOOK": HOOK, **env}
        self.pid, self.fd = pty.fork()
        if self.pid == 0:
            os.execve(f"/box/bin/{name}", [name, *args], env)
        fcntl.ioctl(self.fd, termios.TIOCSWINSZ, struct.pack("HHHH", HEIGHT, WIDTH, 0, 0))

    def pump(self, seconds):
        until = time.time() + seconds
        while time.time() < until and self.status is None:
            if not select.select([self.fd], [], [], 0.05)[0]:
                continue
            try:
                new = os.read(self.fd, 65536)
            except OSError:
                new = b""
            if not new:
                self.status = os.waitstatus_to_exitcode(os.waitpid(self.pid, 0)[1])
                return
            for asked, answered in ANSWERS.items():
                if asked in new:
                    os.write(self.fd, answered)
            self.wrote = time.time()
            self.out += new
            said = [dict(f.partition("=")[::2] for f in s.decode("utf-8", "replace").split(":")) for s in SAID.findall(self.out)]
            self.states, self.said = [s.get("state") for s in said], (said or [{}])[-1]

    def quiet(self):
        """For how many seconds it has written nothing."""
        return time.time() - self.wrote

    def until(self, it_holds, seconds=20):
        end = time.time() + seconds
        while not it_holds() and time.time() < end and self.status is None:
            self.pump(0.2)
        return bool(it_holds())

    def says(self, state, seconds=20):
        return self.until(lambda: self.states[-1:] == [state], seconds)

    def write(self, text):
        if self.status is None:
            os.write(self.fd, text.encode())

    def keys(self, keys):
        """Not as a paste: what comes in one piece may be taken for one."""
        for key in keys:
            self.write(key)
            self.pump(0.02)
        self.pump(0.5)

    def turn(self, text, ends="done"):
        """Whether it worked, and ended so."""
        before = len(self.states)
        self.keys(text)
        self.keys("\r")
        return self.until(lambda: "working" in self.states[before:]) and self.says(ends, 30)

    def asked(self, prompt, seconds=25):
        return self.until(lambda: any(h.get("prompt") == prompt for h in hooks("UserPromptSubmit")), seconds)

    def ended(self, seconds=10):
        return self.until(lambda: self.status is not None, seconds)

    def seen(self):
        text = re.sub(rb"\x1b\][^\x07\x1b]*(\x07|\x1b\\)|\x1b\[[^@-~]*[@-~]|[\x00-\x20]+", b" ", self.out[-6000:])
        return f"states {self.states}, status {self.status}, screen: {text.decode('utf-8', 'replace')[-600:]}"

    def kill(self):
        if self.status is None:
            os.kill(self.pid, signal.SIGKILL)
            self.pump(5)


def run(main, api, *more):
    """With the made-up API; ends the program."""
    api = subprocess.Popen(["python3", "-I", api, "18765", "/tmp/api.jsonl", *more])
    time.sleep(1)
    try:
        main()
    finally:
        api.kill()
    sys.exit(1 if failed else 0)
