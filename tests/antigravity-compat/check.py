"""Run by check.sh in its box: says of each thing Kodare takes for granted of Antigravity CLI whether it holds. What Kodare does
with it: `src-tauri/crates/kodare-terminals/src/agent/antigravity.rs` and `antigravity/prompt.rs`."""
import json
import os
import re
import shutil
import signal
import subprocess
import sys

sys.path.insert(0, "/box/agent-compat")
from agent import HEIGHT, TOLD, WIDTH, Agent, answer, heard, holds, hooks, last, run
from screen import shown

# A key and a model of one's own need no account.
ENV = {
    "GEMINI_API_KEY": "made-up",
    "GOOGLE_GEMINI_BASE_URL": "http://127.0.0.1:18765",
    "AGY_CLI_DISABLE_AUTO_UPDATE": "true",
    "COLORTERM": "truecolor",
}
OWN = "/home/box/.gemini/antigravity-cli"
FOLDER = "/tmp/antigravity-hooks"
KODARES = "/box/kodare-statusline"
ESC, CTRL_C, CTRL_J, CTRL_U = "\x1b", "\x03", "\n", "\x15"


def seen(screen):
    """Whether the prompt is empty, and whether a menu under it takes the keys; None: it is not there. As `antigravity/prompt.rs`,
    which has the same cases."""
    rows = [row.rstrip() for row in screen.split("\n")]
    edges = [at for at, row in enumerate(rows) if len(row) >= 8 and not row.strip("─")]
    for top, bottom in reversed(list(zip(edges, edges[1:]))):
        inside = rows[top + 1:bottom]
        if rows[top] == rows[bottom] and inside and inside[0][:1] in (">", "!") and all(row[:1] in ("", " ") for row in inside[1:]):
            return inside == [">"], any("↑/↓" in row or "esc " in row for row in rows[bottom + 1:])
    return None


def asks_something(screen):
    return seen(screen) is None or seen(screen)[1]


def is_empty(screen):
    return seen(screen) == (True, False)


def the_rule():
    with open("/box/rules.json") as file:
        rules = json.load(file)
    wrong = [
        case["name"]
        for case in rules["screens"]
        for what, says in [("asks", asks_something), ("empty", is_empty)]
        if case.get("agent") == "antigravity" and what in case and says(case["in"]) != case[what]
    ]
    holds("this check reads the screen as Kodare does", not wrong, wrong)


class Agy(Agent):
    """One with Kodare's hooks."""

    def __init__(self, *args, **env):
        super().__init__("agy", "--no-server", "--add-dir", FOLDER, *args, **{**ENV, **env})

    def screen(self):
        return shown(self.out, WIDTH, HEIGHT)

    def rests(self):
        """Kodare types only then, and waits ten seconds for it at most."""
        return self.until(lambda: self.quiet() >= 1 and is_empty(self.screen()), 10)

    def asks(self, question):
        """Kodare types nothing then."""
        return self.until(lambda: question in self.screen(), 5) and asks_something(self.screen())

    def types(self, line):
        """As Kodare does (`send`)."""
        self.rests()
        self.write(f"\x1b[200~{line}\x1b[201~\r")

    def turn(self, text, ends="done"):
        before = len(self.states)
        self.types(text)
        return self.until(lambda: "working" in self.states[before:]) and self.says(ends, 30)

    def seen(self):
        return f"states {self.states}, status {self.status}, screen:\n{self.screen()}"


def called(event="PreInvocation", **has):
    """The last hook of the main session's that has these."""
    all_of = [h for h in own(event) if all(h.get(k) == v for k, v in has.items())]
    return (all_of or [{}])[-1]


def own(event=None):
    return [h for h in hooks(event) if h["conversationId"] == h["rootConversationId"]]


def tell(text, event="PreInvocation"):
    answer(**{event: {"injectSteps": [{"systemMessage": {"systemMessage": text}}]}})


def prepare():
    os.makedirs(f"{OWN}/cache")
    with open(f"{OWN}/settings.json", "w") as file:
        json.dump({"modelProvider": "gemini"}, file)
    with open(f"{OWN}/cache/onboarding.json", "w") as file:
        json.dump({"consumerOnboardingComplete": True, "onboardingComplete": True}, file)
    os.makedirs(f"{FOLDER}/.agents")
    shutil.copy("/box/compat/hooks.json", f"{FOLDER}/.agents/hooks.json")
    os.chmod(f"{FOLDER}/.agents/hooks.json", 0o400)
    for folder in (f"{FOLDER}/.agents", FOLDER):
        os.chmod(folder, 0o500)


def allow_commands():
    """As the user does with the third answer to a question."""
    with open(f"{OWN}/settings.json") as file:
        settings = json.load(file)
    settings["permissions"] = {"allow": ["command(echo)", "command(sleep)"]}
    with open(f"{OWN}/settings.json", "w") as file:
        json.dump(settings, file)


def version():
    says = subprocess.run(["/box/bin/agy", "--version"], capture_output=True, text=True, env={**os.environ, **ENV})
    print(says.stdout.strip())
    holds("its version can be read", re.fullmatch(r"\d+\.\d+\.\d+", says.stdout.strip()), says)
    says = subprocess.run(["/box/bin/agy", "--help"], capture_output=True, text=True, env={**os.environ, **ENV})
    holds("its help names what it is started with", all(o in says.stdout + says.stderr for o in ("--no-server", "--add-dir", "--conversation")))


def the_folder(agy):
    asks = agy.asks("Do you trust the contents") and agy.says("blocked")
    holds("a new folder: it asks, without its prompt, and says so", asks, agy.seen())
    holds("nothing is asked about Kodare's folder", FOLDER not in agy.screen(), agy.seen())
    holds("no hook runs before the first prompt", hooks() == [], hooks())
    agy.write("\r")
    holds("after a yes the first prompt is sent", agy.says("done"), agy.seen())
    holds("the terminal is asked whether it knows of states, and its answer is enough", b"\x1b]7501;?" in agy.out)


def the_hooks():
    events = [h["hookEventName"] for h in hooks()]
    holds("a prompt's hooks, with no question about them", events == ["SessionStart", "PreInvocation", "Stop"], events)
    first = last("SessionStart")
    session = first.get("conversationId", "")
    holds("they have the terminal's environment", first.get("pty") == "t-1", first)
    known = {h.get("conversationId") for h in hooks()} == {session} and re.fullmatch("[0-9a-f-]{36}", session)
    holds("and one session", known, hooks())
    called_first = called(invocationNum=0)
    holds("the prompt", called_first.get("lastUserInput") == "hello", called_first)
    path = f"{OWN}/brain/{session}/.system_generated/logs/transcript_full.jsonl"
    holds("the transcript's place", last("Stop").get("transcriptPath") == path and os.path.exists(path), last("Stop"))
    over = (last("Stop").get("fullyIdle"), last("Stop").get("error"))
    holds("the end of a turn", over == (True, ""), last("Stop"))
    return session


def the_instructions():
    holds("it reads AGENTS.md, and what that brings in", heard("Of AGENTS.md") and heard("Of KODARE.md"))


def the_prompt(agy):
    holds("at rest its prompt is empty", agy.rests(), agy.seen())
    tell("Beside a prompt")
    holds("a line is typed and sent", agy.turn(TOLD) and called(lastUserInput=TOLD), agy.seen())
    holds("the model is told what a prompt's hook says", heard("Beside a prompt"))
    agy.rests()
    agy.write("\x1b[200~its Enter later\x1b[201~")
    agy.pump(0.15)
    agy.write("\r")
    holds("also with its Enter a moment later", agy.until(lambda: called(lastUserInput="its Enter later")), agy.seen())
    agy.says("done")
    agy.rests()
    agy.keys("half a draft")
    holds("a begun text is seen", seen(agy.screen()) == (False, False), agy.seen())
    holds("and it says idle", agy.says("idle", 3), agy.states)
    agy.write(CTRL_J)
    agy.keys("more")
    agy.write("\r")
    holds("two lines are one prompt", agy.until(lambda: called(lastUserInput="half a draft\nmore")), last("PreInvocation"))
    agy.says("done")
    agy.rests()
    agy.keys("/model\r")
    holds("its menu takes the keys, under an empty prompt", agy.asks("Switch Model"), agy.seen())
    agy.write(ESC)
    holds("until it is left", agy.rests(), agy.seen())


def its_tools(agy):
    agy.turn("DOENV")
    holds("a command has the terminal's environment", heard("pty=t-1"), agy.seen())
    after = called(lastUserInput="DOENV", invocationNum=1)
    holds("after a tool the model's next call has a hook", after, hooks()[-4:])
    tell_after = "import json,sys; e=json.load(sys.stdin); print(json.dumps({'injectSteps':[{'systemMessage':{'systemMessage':'Beside a result'}}]} if e.get('invocationNum') else {}))"
    with open("/tmp/after.py", "w") as file:
        file.write(tell_after)
    other = Agy("-i", "DOECHO", KODARE_HOOK="exec python3 -I /tmp/after.py")
    other.says("done")
    holds("the model is told what that says", heard("Beside a result"), other.seen())
    other.kill()
    agy.turn("DOAGENT")
    agy.until(lambda: len([h for h in hooks("Stop") if h["conversationId"] != h["rootConversationId"]]))
    of_agent = [h for h in hooks() if h["conversationId"] != h["rootConversationId"]]
    names = [h["hookEventName"] for h in of_agent]
    under = {h["rootConversationId"] for h in of_agent} == {called()["conversationId"]}
    holds("an agent's hooks name the session it is under", under and names[:1] == ["SessionStart"] and names[-1:] == ["Stop"], names)
    holds("and its end", of_agent[-1:] and of_agent[-1].get("fullyIdle") is True, of_agent[-1:])
    before = len(own("Stop"))
    agy.turn("DOLATER", "working")
    agy.until(lambda: len(own("Stop")) > before)
    waits = own("Stop")[-1].get("fullyIdle") is False and agy.states[-1:] == ["working"]
    holds("a command in the background: it works until that is over", waits and agy.says("done", 15), agy.seen())
    woke = own("PreInvocation")[-1]
    holds("then it wakes itself, with the same prompt", (woke.get("invocationNum"), woke.get("lastUserInput")) == (0, "DOLATER"), woke)
    before = len(own("Stop"))
    agy.turn("DOLATER", "working")
    agy.until(lambda: len(own("Stop")) > before)
    before = len(own("PreInvocation"))
    agy.types("meanwhile")
    agy.says("done", 15)
    calls = [(h.get("invocationNum"), h.get("lastUserInput")) for h in own("PreInvocation")[before:]]
    holds("a prompt meanwhile: known by its text, and the wake has the same", calls == [(0, "meanwhile")] * 2, calls)


def its_questions(agy):
    asks = agy.turn("DOTOUCH", "blocked") and agy.said.get("kind") == "permission"
    holds("a command that must be allowed: it says so", asks, f"{agy.said} {agy.seen()}")
    holds("without its prompt", agy.asks("Run this command?"), agy.seen())
    agy.write("\r")
    holds("allowed: it works, and is done", agy.says("done") and os.path.exists("made"), agy.seen())
    asks = agy.turn("DOASK", "blocked") and agy.said.get("kind") == "question"
    holds("a question of its own: it says so", asks, f"{agy.said} {agy.seen()}")
    holds("without its prompt too", agy.asks("Red or blue?"), agy.seen())
    agy.write(ESC)
    holds("left with Esc: it goes on, and is done", agy.says("done"), agy.seen())


def the_users_stops(agy):
    before = len(hooks("Stop"))
    agy.turn("DOREFUSED", "blocked")
    agy.asks("Run this command?")
    agy.write(ESC)
    holds("refused with Esc: idle", agy.says("idle") and not os.path.exists("refused"), agy.seen())
    for name, key in [("Esc", ESC), ("Ctrl+C", CTRL_C)]:
        agy.turn("DOLONG", "working")
        agy.pump(2)
        agy.write(key)
        holds(f"a turn stopped with {name}: idle", agy.says("idle", 5), agy.seen())
        holds("its prompt is there again", seen(agy.screen()) is not None, agy.seen())
        agy.write(CTRL_U)
    holds("and no hook", len(hooks("Stop")) == before, hooks()[-4:])
    failed = agy.turn("DOBROKEN", "error") and "Key refused" in last("Stop").get("error", "")
    holds("a refused key: an error, and a hook that says so", failed, f"{last('Stop')} {agy.seen()}")


def the_hooks_are_safe():
    want = open("/box/compat/hooks.json").read()
    agy = Agy("--mode", "accept-edits", "-i", "DOHOOKS")
    agy.says("done")
    agy.turn("DORULE")
    is_same = open(f"{FOLDER}/.agents/hooks.json").read() == want and os.listdir(f"{FOLDER}/.agents") == ["hooks.json"]
    holds("the agent cannot write among Kodare's hooks", is_same and heard("permission denied"), agy.seen())
    agy.kill()


def it_goes_on(agy, session):
    os.kill(agy.pid, signal.SIGHUP)
    holds("its terminal closed: status 0", agy.ended() and agy.status == 0, agy.status)
    agy = Agy("--conversation", session)
    holds("it can go on in the session", agy.says("idle") and agy.rests(), agy.seen())
    before = len(hooks("SessionStart"))
    agy.turn("after a close")
    now = (called(lastUserInput="after a close").get("conversationId"), len(hooks("SessionStart")))
    holds("which is the same, and no hook says that it began", now == (session, before), now)
    agy.turn("DOSLEEP", "working")
    agy.pump(2)
    agy.kill()
    holds("killed: another status", agy.status != 0, agy.status)
    agy = Agy("--conversation", session, "-i", "go on")
    holds("killed: it goes on, with a prompt", agy.says("done") and called(lastUserInput="go on").get("conversationId") == session, agy.seen())
    return agy


def it_ends(agy, session):
    agy.rests()
    agy.keys("/clear\r")
    agy.rests()
    agy.turn("after clear")
    now = last("SessionStart").get("conversationId")
    holds("after /clear the next prompt has a new session", now not in (session, None), now)
    agy.rests()
    agy.keys("/exit\r")
    holds("ended by the user: status 0", agy.ended() and agy.status == 0, agy.seen())
    unknown = "11111111-1111-4111-8111-111111111111"
    agy = Agy("--conversation", unknown, "-i", "with an id")
    agy.says("done")
    first = last("SessionStart")
    is_new = first.get("lastUserInput") == "with an id" and first.get("conversationId") not in (unknown, session)
    holds("an id that it does not know: a new session", is_new, first)
    agy.kill()


def without_colours():
    agy = Agy("-i", "DOTOUCH", NO_COLOR="1", COLORTERM="", TERM="xterm")
    asks = agy.says("blocked") and agy.asks("Run this command?")
    agy.write(ESC)
    holds("without colours its question and its prompt look the same", asks and agy.says("idle") and seen(agy.screen()), agy.seen())
    agy.kill()


def hooks_that_fail():
    for name, hook in [("is missing", "exec /no/such/hook"), ("fails", "exit 2")]:
        agy = Agy("-i", "DOECHO", KODARE_HOOK=hook)
        holds(f"a hook that {name}: it goes on", agy.says("done") and "Done." in agy.screen(), agy.seen())
        agy.kill()


def kodares_own_hook():
    if not os.path.exists(KODARES):
        return print("-       Kodare's own hook program: not given")
    runtime = "/tmp/run"
    pty = f"{runtime}/kodare/pty"
    os.makedirs(pty, mode=0o700)
    os.chmod(runtime, 0o700)
    os.chmod(f"{runtime}/kodare", 0o700)
    # The files that Kodare makes for a terminal.
    for name, value in [("settings", {}), ("messages", {"waiting": [{"id": "m1", "text": "Kodare: DEC-000013 answered"}]})]:
        path = f"{pty}/t-1.{name}.json"
        with open(path, "w") as file:
            json.dump(value, file)
        os.chmod(path, 0o600)
    agy = Agy("-i", "hello again", XDG_RUNTIME_DIR=runtime, KODARE_HOOK=f"exec {KODARES} hook antigravity")
    agy.says("done")
    agy.pump(1)
    try:
        with open(f"{pty}/t-1.state.json") as file:
            state = json.load(file)
    except OSError as error:
        state = {"none": str(error)}
    holds("Kodare's own hook reads its messages", state.get("event") == "Stop" and state.get("sessionId"), f"{state} {os.listdir(pty)}")
    holds("and what it says reaches the model", heard("Kodare: DEC-000013 answered"), agy.seen())
    agy.kill()


def main():
    the_rule()
    prepare()
    version()
    os.makedirs(".kodare")
    with open("AGENTS.md", "w") as file:
        file.write("Of AGENTS.md\n@[KODARE.md](.kodare/KODARE.md)\n")
    with open(".kodare/KODARE.md", "w") as file:
        file.write("Of KODARE.md\n")
    agy = Agy("-i", "hello")
    the_folder(agy)
    session = the_hooks()
    the_instructions()
    the_prompt(agy)
    its_questions(agy)
    agy.kill()
    without_colours()
    allow_commands()
    agy = Agy("--conversation", session)
    agy.says("idle")
    its_tools(agy)
    the_users_stops(agy)
    agy = it_goes_on(agy, session)
    it_ends(agy, session)
    hooks_that_fail()
    the_hooks_are_safe()
    kodares_own_hook()


ANSWERS = "/tmp/answers.json"
with open("/box/compat/answers.json") as given, open(ANSWERS, "w") as made:
    made.write(given.read().replace("HOOKS/", f"{FOLDER}/"))
run(main, "/box/compat/geminimodel.py", ANSWERS)
