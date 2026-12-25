"""Run by check.sh in its box: says of each thing Kodare takes for granted of opencode whether it holds. What Kodare does with it:
`src-tauri/crates/kodare-terminals/src/agent/opencode.rs` and `opencode/`."""
import base64
import http.client
import json
import os
import signal
import subprocess
import sys
import threading
import time

sys.path.insert(0, "/box/agent-compat")
from agent import TOLD, Agent, holds, lines, run

PROJECT, PASSWORD = "/box/project", "made-up-password"
MODEL = {"name": "Made up", "limit": {"context": 100000, "output": 4000}}
FAKE = {"name": "Fake", "package": "@opencode/ai/providers/openai-compatible", "models": {"m1": MODEL}}
FAKE["settings"] = {"baseURL": "http://127.0.0.1:18765/v1", "apiKey": "made-up"}
ASKS = [{"action": "shell", "resource": "touch *", "effect": "ask"}]
CONFIG = {"model": "fake/m1", "providers": {"fake": FAKE}, "permissions": ASKS}
PLUGIN = 'import { writeFileSync } from "node:fs"\nwriteFileSync("/tmp/plugin-ran", "x")\nexport default { id: "x", async setup() {} }\n'
OURS, GONE, UNTRUSTED = ("ses_" + c * 26 for c in "abc")
ENDS = tuple("session.execution." + end for end in ("succeeded", "failed", "interrupted"))


def until(it_holds, seconds=20):
    end = time.time() + seconds
    while not it_holds() and time.time() < end:
        time.sleep(0.05)
    return it_holds()


def environment(**more):
    return {**os.environ, "OPENCODE_PASSWORD": PASSWORD, **more}


def told_the_model():
    return lines("/tmp/api.jsonl")


class Server:
    """One as Kodare starts it, and what its events said."""

    def __init__(self, **more):
        serve = ["opencode", "serve", "--stdio", "--port", "0"]
        pipe = subprocess.PIPE
        self.process = subprocess.Popen(serve, stdin=pipe, stdout=pipe, stderr=subprocess.DEVNULL, env=environment(**more))
        self.first = self.process.stdout.readline()
        threading.Thread(target=self.process.stdout.read, daemon=True).start()
        self.url = json.loads(self.first)["url"]
        self.heard, self.silent = [], False
        stream = self.call("GET", "/api/event", whole=False)
        threading.Thread(target=self.listen, args=[stream], daemon=True).start()

    def call(self, method, path, body=None, password=PASSWORD, whole=True):
        """The status and the answer; the open answer itself when not `whole`."""
        web = http.client.HTTPConnection(self.url.removeprefix("http://"), timeout=None if not whole else 20)
        login = base64.b64encode(f"opencode:{password}".encode()).decode()
        head = {"Authorization": f"Basic {login}", "Content-Type": "application/json", "Connection": "close"}
        web.request(method, path, None if body is None else json.dumps(body), head)
        answer = web.getresponse()
        if not whole:
            return answer
        text = answer.read()
        try:
            return answer.status, json.loads(text or b"null")
        except ValueError:
            return answer.status, text[:200]

    def listen(self, stream):
        try:
            for line in stream:
                if line.startswith(b"data:"):
                    self.heard.append(json.loads(line[5:]))
        except (OSError, http.client.HTTPException):
            pass
        self.silent = True

    def of(self, id, since=0, *kinds):
        """The events of the session, of those kinds."""
        mine = [e for e in self.heard[since:] if id in (e["data"].get("sessionID"), e["data"].get("form", {}).get("sessionID"))]
        return [e for e in mine if not kinds or e["type"] in kinds]

    def comes(self, id, since, *kinds, seconds=20):
        until(lambda: self.of(id, since, *kinds), seconds)
        return (self.of(id, since, *kinds) or [{"type": None, "data": {}}])[0]

    def says(self, how, session, /, **body):
        return self.call("POST", f"/api/session/{session}/{how}", body)[0]

    def turn(self, id, text, seconds=30):
        """The event it ended with, and where its events begin."""
        since = len(self.heard)
        self.says("prompt", id, text=text)
        return self.comes(id, since, *ENDS, seconds=seconds), since

    def session(self, id):
        return (self.call("GET", f"/api/session/{id}")[1] or {}).get("data") or {}

    def time(self, id):
        """When it began and stopped working."""
        told = self.session(id).get("time") or {}
        return told.get("busy") or 0, told.get("idle") or 0

    def runs(self):
        return self.call("GET", "/api/session/active")[1]

    def seen(self, id, since=0):
        kinds = [e["type"] for e in self.of(id, since) if "delta" not in e["type"]]
        return f"{kinds[-12:]} {json.dumps(self.session(id))[:500]}"

    def close(self):
        self.process.stdin.close()
        try:
            return self.process.wait(5)
        except subprocess.TimeoutExpired:
            self.process.kill()
            return None


class Window(Agent):
    """opencode's own, in a terminal, as a client of the server. It is read all the time, as the check waits for the server."""

    def __init__(self, server, id):
        super().__init__("opencode", "--server", server.url, "--session", id, OPENCODE_PASSWORD=PASSWORD)
        threading.Thread(target=self.read, daemon=True).start()
        until(lambda: len(self.out) > 2000 and self.quiet() > 1.5)

    def read(self):
        while self.status is None:
            self.pump(1)

    def keys(self, keys):
        """In one piece."""
        self.write(keys)
        time.sleep(0.5)


def running(sessions):
    """How the answer about those that run says so: the ids are its keys."""
    return {"data": {id: {"type": "running"} for id in sessions}}


def it_starts():
    server = Server()
    holds("serve says its address first", server.url.startswith("http://127.0.0.1:"), server.first)
    wrong = server.call("GET", "/api/session/active", password="wrong")[0]
    holds("another password is refused", wrong == 401, wrong)
    holds("the stream begins at once", until(lambda: server.heard), server.heard)
    refused = server.call("POST", "/api/session", {"id": "abc", "location": {"directory": PROJECT}})[0]
    holds("an id that does not begin with ses is refused", 400 <= refused < 500, refused)
    status, made = server.call("POST", "/api/session", {"id": OURS, "location": {"directory": PROJECT}})
    holds("a session with an id of ours", status == 200 and made["data"]["id"] == OURS, made)
    holds("it has begun no work", server.time(OURS) == (0, 0) and "outcome" not in server.session(OURS), server.session(OURS))
    missing = server.call("GET", f"/api/session/{GONE}")[0]
    holds("one that is not there: 404", missing == 404, missing)
    # Straight away: before the configuration is read, a prompt could go to opencode's own model.
    end, since = server.turn(OURS, "hello")
    kinds = [e["type"] for e in server.of(OURS, since, "session.inbox.enqueued", "session.execution.started", *ENDS)]
    works = ["session.inbox.enqueued", "session.execution.started", "session.execution.succeeded"]
    holds("the first prompt over the connection: given, works, done", kinds == works, server.seen(OURS, since))
    models = [e["data"].get("model") for e in server.of(OURS, since, "session.step.started")]
    holds("by the user's model", bool(models) and all("fake" in json.dumps(m) for m in models), models)
    given = server.comes(OURS, since, "session.inbox.enqueued")["data"].get("item") or {}
    holds("the prompt's text is in its event", given.get("payload", {}).get("text") == "hello", given)
    busy, idle = server.time(OURS)
    holds("its record: it stopped after it began, and succeeded", 0 < busy <= idle and server.session(OURS).get("outcome") == "succeeded", server.session(OURS))
    return server


def its_turns(server):
    since = len(server.heard)
    server.says("prompt", OURS, text="DOTOUCH")
    asked = server.comes(OURS, since, "permission.asked")["data"]
    holds("a permission: an event with its id", bool(asked.get("id")), server.seen(OURS, since))
    holds("those that run: also one that asks", server.runs() == running([OURS]), server.runs())
    waits = server.call("GET", f"/api/session/{OURS}/permission")[1]
    holds("what it asks can be asked for", [a["id"] for a in waits["data"]] == [asked.get("id")], waits)
    server.call("POST", f"/api/session/{OURS}/permission/{asked.get('id')}/reply", {"decision": "once"})
    replied = server.comes(OURS, since, "permission.replied")["data"]
    holds("answered: an event with the same id", replied.get("requestID") == asked.get("id"), replied)
    end = server.comes(OURS, since, *ENDS)["type"]
    holds("and it goes on to its end", end == ENDS[0], server.seen(OURS, since))
    holds("then none runs", server.runs() == running([]), server.runs())

    since = len(server.heard)
    server.says("prompt", OURS, text="DOASK")
    form = server.comes(OURS, since, "form.created")["data"].get("form") or {}
    waits = server.call("GET", f"/api/session/{OURS}/form")[1]
    holds("a question: an event with its id, and it can be asked for", form.get("id") and [a["id"] for a in waits["data"]] == [form["id"]], f"{form} {waits}")
    answer = {field["key"]: "Alpha" for field in form.get("fields", [])}
    server.call("POST", f"/api/session/{OURS}/form/{form.get('id')}/reply", {"answer": answer})
    replied = server.comes(OURS, since, "form.replied")["data"]
    holds("answered: an event with the same id", form.get("id") and replied.get("id") == form["id"], replied)
    holds("and it goes on to its end", server.comes(OURS, since, *ENDS)["type"] == ENDS[0], server.seen(OURS, since))

    with open(f"{PROJECT}/a.txt", "w") as file:
        file.write("x\n")
    _, since = server.turn(OURS, "DOREAD")
    named, called = (server.comes(OURS, since, f"session.tool.{of}")["data"] for of in ("input.started", "called"))
    holds("a tool is named before it is called, with the same id", named.get("name") == "read" and named["id"] == called.get("id"), f"{named} {called}")

    end, since = server.turn(OURS, "DOENV")
    called = server.comes(OURS, since, "session.tool.called")["data"].get("input")
    holds("a command is in its call", called == {"command": "env"}, called)
    results = [m for m in told_the_model()[-1]["messages"] if m["role"] == "tool"]
    env = json.dumps(results[-1:])
    holds("a command has the server's environment, without the password", end["type"] == ENDS[0] and "KODARE_PTY_ID=t-1" in env and PASSWORD not in env, env[-600:])


def its_other_ends(server):
    since = len(server.heard)
    server.says("prompt", OURS, text="DOLONG")
    until(lambda: any("delta" in e["type"] for e in server.of(OURS, since)))
    server.call("POST", f"/api/session/{OURS}/interrupt")
    end = server.comes(OURS, since, *ENDS)
    outcome = server.session(OURS).get("outcome")
    holds("stopped: interrupted, also in its record", (end["type"], outcome) == (ENDS[2], "interrupted"), f"{outcome} {server.seen(OURS, since)}")
    for text, kind in (("DOQUOTA", "provider.quota"), ("DOLOGIN", "provider.auth")):
        end, since = server.turn(OURS, text)
        outcome = server.session(OURS).get("outcome")
        found = (end["type"], end["data"].get("error", {}).get("type"), outcome)
        holds(f"an error of the model's: {kind}, also in its record", found == (ENDS[1], kind, "failed"), f"{found} {server.seen(OURS, since)}")


def what_goes_on_after_a_turn(server):
    end, since = server.turn(OURS, "DOBACK")
    done = [e["data"].get("metadata") or {} for e in server.of(OURS, since, "session.tool.success")]
    shell = next((m.get("shellID") for m in done if m.get("status") == "running"), None)
    holds("a command in the background: running, with its id, and the turn ends", shell and end["type"] == ENDS[0], done)

    def ended():
        items = [e["data"]["item"]["payload"] for e in server.of(OURS, since, "session.inbox.enqueued")]
        return [i for i in items if (i.get("metadata") or {}).get("shellID") == shell]

    holds("its end comes to the session by itself", until(ended), server.seen(OURS, since))
    until(lambda: len(server.of(OURS, since, *ENDS)) > 1)
    end, since = server.turn(OURS, "DOAGENT")
    made = [e["data"] for e in server.heard[since:] if e["type"] == "session.created"]
    holds("an agent of its own: a session below this one", [m.get("parentID") for m in made] == [OURS], made)
    below = made[0]["sessionID"] if made else GONE
    holds("which works and ends by itself", server.comes(below, since, *ENDS)["type"] == ENDS[0], server.seen(below, since))
    until(lambda: server.runs() == running([]) and len(server.of(OURS, since, *ENDS)) > 1, 10)
    return below


def an_agent_from_before(server, below):
    """Another server does not tell again that it was made. The made-up model has to know its id."""
    with open("/box/compat/answers.json") as file:
        answers = json.load(file)
    answers["tools"] = {"DOAGAIN": ["subagent", {"agent": "general", "description": "Go on", "prompt": "look", "sessionID": below}]}
    with open("/tmp/again.json", "w") as file:
        json.dump(answers, file)
    api = subprocess.Popen(["python3", "-I", "/box/agent-compat/chatmodel.py", "18766", "/tmp/again.jsonl", "/tmp/again.json"])
    time.sleep(1)
    settings = {**CONFIG, "providers": {"fake": {**FAKE, "settings": {**FAKE["settings"], "baseURL": "http://127.0.0.1:18766/v1"}}}}
    server.close()
    configure(settings)
    server = Server()
    _, since = server.turn(OURS, "DOAGAIN")
    works = server.comes(below, since, *ENDS)["type"] == ENDS[0]
    kinds = [e["type"] for e in server.heard[since:]]
    of = [e["data"].get("metadata", {}).get("sessionID") for e in server.of(OURS, since, "session.tool.progress")]
    began = next((at for at, e in enumerate(server.heard) if at >= since and e in server.of(below, since, "session.execution.started")), 0)
    first = "session.tool.progress" in kinds[:began - since]
    holds("an agent from before: not made again, but named by its call before it works", works and "session.created" not in kinds and of[:1] == [below] and first, f"{of} {kinds}")
    until(lambda: server.runs() == running([]) and len(server.of(OURS, since, *ENDS)) > 1, 10)
    server.close()
    api.kill()
    configure(CONFIG)
    return Server()


def a_window_that_is_closed(server):
    for name in ("closed with its terminal", "whose server is gone"):
        window = Window(server, OURS)
        if name.endswith("gone"):
            server.close()
            time.sleep(1)
        stays = window.status is None
        os.kill(window.pid, signal.SIGHUP)
        left = until(lambda: window.status is not None, 5) and window.out.count(b"\x1b[?1049l") == window.out.count(b"\x1b[?1049h") == 1
        holds(f"a window {name} leaves the full screen", stays and left, f"{stays} {window.status} {window.out[-300:]}")


def what_it_is_told(server, window):
    line = os.popen(f"tr '\\0' ' ' < /proc/{window.pid}/cmdline").read()
    holds("the window runs, with the address in its command line", window.status is None and server.url in line, f"{line} {window.out[-400:]}")
    window.keys("half a draft")
    since = len(server.heard)
    status = server.says("synthetic", OURS, id="msg_kodare0001", text=TOLD, description=TOLD)
    end = server.comes(OURS, since, *ENDS)["type"]
    holds("a line wakes one at rest", status == 200 and end == ENDS[0], f"{status} {server.seen(OURS, since)}")
    holds("the model gets it", TOLD in json.dumps(told_the_model()[-1]), "")
    shown = until(lambda: TOLD.split()[1].encode() in window.out, 5)
    holds("the window shows it", shown, window.out[-600:])
    since = len(server.heard)
    again = server.says("synthetic", OURS, id="msg_kodare0001", text=TOLD, description=TOLD)
    time.sleep(2)
    twice = json.dumps(told_the_model()[-1]).count(TOLD)
    holds("the same id again: taken, and no second message", again == 200 and not server.of(OURS, since, "session.execution.started") and twice == 1, f"{again} {twice} {server.seen(OURS, since)}")
    window.keys("\r")
    texts = lambda: [e["data"]["item"]["payload"].get("text") for e in server.of(OURS, since, "session.inbox.enqueued")]
    until(texts)
    holds("the text begun in the window is still there", texts() == ["half a draft"], texts())
    server.comes(OURS, since, *ENDS)

    since = len(server.heard)
    server.says("prompt", OURS, text="DOSLEEP")
    server.comes(OURS, since, "session.tool.called")
    server.says("synthetic", OURS, id="msg_kodare0002", text="Kodare: in the turn", description="Kodare: in the turn")
    end = server.comes(OURS, since, *ENDS)["type"]
    reached = "Kodare: in the turn" in json.dumps(told_the_model()[-1])
    one = len(server.of(OURS, since, "session.execution.started")) == 1
    holds("a line in a turn reaches its next step", end == ENDS[0] and reached and one, server.seen(OURS, since))

    since = len(server.heard)
    server.says("synthetic", OURS, text="Kodare: for later", description="Kodare: for later", resume=False)
    time.sleep(2)
    holds("with resume false it wakes nothing", not server.of(OURS, since, "session.execution.started"), server.seen(OURS, since))
    server.turn(OURS, "and now")
    holds("and comes with the next prompt", "Kodare: for later" in json.dumps(told_the_model()[-1]), "")
    window.keys("\x03")
    holds("Ctrl+C in an empty prompt ends the window", until(lambda: window.status is not None) and window.status == 0, window.status)
    holds("and not the server", server.process.poll() is None and not server.silent)


def it_goes_on(server):
    """Killed, closed, and open in another."""
    before = server.time(OURS)
    since = len(server.heard)
    server.says("prompt", OURS, text="DOSLEEP")
    server.comes(OURS, since, "session.tool.called")
    working = int(time.time() * 1000)
    during = server.time(OURS)
    holds("while it works: it began later than it stopped", before[0] < during[0] <= working and during[0] > during[1], f"{before} {during}")
    other = Server()
    holds("another server sees that by the times", other.time(OURS) == during, other.session(OURS))
    holds("but not in what runs there", other.runs() == running([]), other.runs())
    other.close()
    os.kill(server.process.pid, signal.SIGKILL)
    server.process.wait()
    holds("a killed server ends the stream", until(lambda: server.silent, 5))
    server = Server()
    holds("killed at work: its times stay so", server.time(OURS) == during, f"{during} {server.session(OURS)}")
    holds("and it does not run", server.runs() == running([]), server.runs())
    server.says("synthetic", OURS, text="Kodare: it was killed", description="Kodare: it was killed", resume=False)
    end, since = server.turn(OURS, "Kodare: go on")
    asked = json.dumps(told_the_model()[-1])
    holds("it goes on when asked, and is told", end["type"] == ENDS[0] and "it was killed" in asked and "half a draft" in asked, server.seen(OURS, since))
    window = Window(server, OURS)
    rests = server.session(OURS)
    other = Server()
    holds("one that is open at rest looks as any that rests", other.session(OURS) == rests and other.runs() == running([]), other.session(OURS))
    other.close()

    since = len(server.heard)
    server.says("prompt", OURS, text="DOSLEEP")
    server.comes(OURS, since, "session.tool.called")
    begun = time.time()
    status = server.close()
    holds("the server ends with its stdin, also at work", status is not None and time.time() - begun < 3, status)
    os.kill(window.pid, signal.SIGKILL)
    server = Server()
    busy, idle = server.time(OURS)
    holds("closed at work: its times stay as after a kill", busy > idle, server.session(OURS))
    server.close()
    # Kodare can be gone before it is up.
    serve = ["opencode", "serve", "--stdio", "--port", "0"]
    late = subprocess.Popen(serve, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, env=environment())
    holds("one that is started with a closed stdin ends", until(lambda: late.poll() is not None, 10), late.poll())


def without_the_project():
    os.makedirs(f"{PROJECT}/.opencode/plugins")
    with open(f"{PROJECT}/.opencode/plugins/x.ts", "w") as file:
        file.write(PLUGIN)
    for more, runs in (({"OPENCODE_DISABLE_PROJECT_CONFIG": "1"}, False), ({}, True)):
        server = Server(**more)
        server.call("POST", "/api/session", {"id": UNTRUSTED, "location": {"directory": PROJECT}})
        end, _ = server.turn(UNTRUSTED, "hello")
        ran = until(lambda: os.path.exists("/tmp/plugin-ran"), 5)
        what = "a project's plugin runs" if runs else "OPENCODE_DISABLE_PROJECT_CONFIG leaves a project's plugin out"
        holds(what, ran == runs and end["type"] == ENDS[0], ran)
        server.close()


def configure(settings):
    with open("/home/box/.config/opencode/opencode.json", "w") as file:
        json.dump(settings, file)


def main():
    os.makedirs("/home/box/.config/opencode")
    configure(CONFIG)
    version = subprocess.run(["opencode", "--version"], capture_output=True, text=True).stdout.strip()
    print(version)
    holds("its version", version.startswith("opencode v2."), version)
    helps = subprocess.run(["opencode", "--help"], capture_output=True, text=True)
    holds("its help names --standalone", "--standalone" in helps.stdout + helps.stderr)
    os.environ["KODARE_PTY_ID"] = "t-1"
    server = it_starts()
    its_turns(server)
    its_other_ends(server)
    server = an_agent_from_before(server, what_goes_on_after_a_turn(server))
    what_it_is_told(server, Window(server, OURS))
    it_goes_on(server)
    server = Server()
    a_window_that_is_closed(server)
    without_the_project()


run(main, "/box/agent-compat/chatmodel.py", "/box/compat/answers.json")
