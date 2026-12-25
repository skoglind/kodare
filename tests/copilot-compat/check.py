"""Run by check.sh in its box: says of each thing Kodare takes for granted of Copilot CLI whether it holds. What Kodare does
with it: `src-tauri/crates/kodare-terminals/src/agent/copilot.rs` and `copilot/prompt.rs`."""
import json
import os
import re
import signal
import subprocess
import sys
import uuid

sys.path.insert(0, "/box/agent-compat")
from agent import HEIGHT, TOLD, WIDTH, Agent, answer, heard, holds, hooks, last, run
from screen import shown

# A model of one's own needs no account. The colours as in Kodare's terminal.
ENV = {
    "COPILOT_OFFLINE": "true",
    "COPILOT_AUTO_UPDATE": "false",
    "COPILOT_MODEL": "made-up",
    "COPILOT_PROVIDER_BASE_URL": "http://127.0.0.1:18765/v1",
    "COPILOT_PROVIDER_API_KEY": "made-up",
    "COLORTERM": "truecolor",
}
SESSIONS = "/home/box/.copilot/session-state"
ESC, CTRL_C, CTRL_U, DOWN = "\x1b", "\x03", "\x15", "\x1b[B"


def box(screen):
    """What is in the prompt's box; None: it is not there. As `copilot/prompt.rs`, which has the same cases."""
    rows = screen.split("\n")
    for top, first, below, bottom in ["╻▄▄▄▄▄▄▄▄", "┃", "┃", "╹▀▀▀▀▀▀▀▀"], ["────────", "❯!", " ", "────────"]:
        end = max((at for at, row in enumerate(rows) if bottom in row), default=0)
        column = rows[end].find(bottom)
        begin = max((at for at in range(end) if rows[at].find(top) == column), default=end)
        inside = [row[column:] or " " for row in rows[begin + 1:end]]
        if inside and inside[0][0] in first and all(row[0] == below for row in inside[1:]):
            return "".join(row[1:] for row in inside)
    return None


def is_empty(inside):
    return inside is not None and not inside.strip()


def the_rule():
    with open("/box/rules.json") as file:
        rules = json.load(file)
    wrong = [
        case["name"]
        for case in rules["screens"]
        for what, says in [("asks", lambda b: b is None), ("empty", is_empty)]
        if case.get("agent") == "copilot" and what in case and says(box(case["in"])) != case[what]
    ]
    holds("this check reads the screen as Kodare does", not wrong, wrong)


class Copilot(Agent):
    """One with Kodare's hooks."""

    def __init__(self, *args, **env):
        super().__init__("copilot", "--plugin-dir", "/box/compat/plugin", *args, **{**ENV, **env})

    def screen(self):
        return shown(self.out, WIDTH, HEIGHT)

    def rests(self):
        """Kodare types only then, and waits ten seconds for it at most. The logo blinks all the time."""
        return self.until(lambda: self.quiet() >= 1 and is_empty(box(self.screen())), 10)

    def asks(self, question):
        """Kodare types nothing then."""
        return self.until(lambda: question in self.screen(), 5) and box(self.screen()) is None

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


def version():
    says = subprocess.run(["/box/bin/copilot", "--version"], capture_output=True, text=True, env={**os.environ, **ENV})
    print(says.stdout.strip())
    words = (word.lstrip("v").rstrip(".") for word in says.stdout.split())
    found = next((word for word in words if re.fullmatch(r"\d+(\.\d+)+", word)), "")
    holds("its version can be read", says.returncode == 0 and found.count(".") == 2, says)


def the_folder(copilot):
    asks = copilot.asks("Do you trust the files") and copilot.states == ["idle"]
    holds("a new folder: it asks, without its prompt, and says that it is idle", asks, copilot.seen())
    holds("no hook runs before the first prompt", hooks() == [], hooks())
    # Remembered, else each start asks.
    copilot.keys([DOWN, "\r"])
    holds("after a yes the first prompt is sent", copilot.asked("hello") and copilot.says("done"), copilot.seen())


def the_hooks():
    events = [h["hook_event_name"] for h in hooks()]
    holds("a prompt's hooks, with no question about them", events == ["SessionStart", "UserPromptSubmit", "Stop"], events)
    first = last("SessionStart")
    session = first.get("session_id", "")
    holds("they have the terminal's environment", first.get("pty") == "t-1", first)
    known = {h.get("session_id") for h in hooks()} == {session} and re.fullmatch("[0-9a-f-]{36}", session)
    holds("and one session, a new one", known and first.get("source") == "new", hooks())
    path = f"{SESSIONS}/{session}/events.jsonl"
    holds("the transcript's place", last("Stop").get("transcript_path") == path and os.path.exists(path), last("Stop"))
    return session


def the_prompt(copilot):
    holds("at rest its prompt is empty", copilot.rests(), copilot.seen())
    answer(UserPromptSubmit={"additionalContext": "Beside a prompt"})
    holds("a line is typed and sent", copilot.turn(TOLD) and copilot.asked(TOLD, 1), copilot.seen())
    holds("the model is told what a prompt's hook says", heard("Beside a prompt"))
    copilot.rests()
    copilot.write("\x1b[200~its Enter later\x1b[201~")
    copilot.pump(0.15)
    copilot.write("\r")
    holds("also with its Enter a moment later", copilot.asked("its Enter later"), copilot.seen())
    copilot.rests()
    copilot.keys("half a draft")
    holds("a begun text is seen", box(copilot.screen()) == " half a draft", copilot.seen())
    holds("and it still says done", copilot.states[-1:] == ["done"], copilot.states)
    copilot.write("\n")
    copilot.keys("more")
    holds("also on two lines", "more" in (box(copilot.screen()) or ""), copilot.seen())
    copilot.write("\r")
    holds("they are one prompt", copilot.asked("half a draft\nmore") and copilot.says("done"), last("UserPromptSubmit"))


def its_tools(copilot):
    answer(PostToolUse={"additionalContext": "Beside a result"})
    copilot.turn("DOECHO", "done")
    tool = last("PostToolUse")
    is_shell = tool.get("tool_name") == "Bash" and tool.get("tool_input", {}).get("command") == "echo made"
    holds("a command's hook", is_shell and bool(tool.get("tool_use_id")), f"{tool} {copilot.seen()}")
    holds("the model is told what a tool's hook says", heard("Beside a result"))
    copilot.turn("DOFAIL")
    holds("a tool that fails has a hook", last("PostToolUseFailure").get("tool_name") == "Read", hooks()[-3:])
    session = last("Stop").get("session_id")
    copilot.turn("DOAGENT")
    copilot.until(lambda: hooks("SubagentStop"))
    ids = [last(of).get("agent_id") for of in ("SubagentStart", "SubagentStop")]
    holds("an agent's hooks have its id", ids[0] is not None and ids[0] == ids[1], ids)
    own = [h for h in hooks() if h.get("session_id") not in (session, None)]
    names = {h["hook_event_name"] for h in own}
    marked = all(h.get("agent_id") == ids[0] for h in own)
    holds("and so have those of its own session", marked and names == {"UserPromptSubmit", "Stop"}, own)
    for name, stop in [("in /tasks", lambda: (copilot.types("/tasks"), copilot.pump(1), copilot.write("x"))), ("with Ctrl+C", lambda: copilot.write(CTRL_C))]:
        turns, ended = len(hooks("Stop")), len(hooks("SubagentStop"))
        copilot.turn("DOBGAGENT", "working")
        copilot.until(lambda: len(hooks("Stop")) > turns)
        copilot.pump(2)
        works = copilot.states[-1:] == ["working"]
        stop()
        gone = copilot.says("done", 5) and len(hooks("SubagentStop")) == ended
        holds(f"an agent stopped {name} after the turn: done at once, and no hook", works and gone, f"{hooks()[-3:]} {copilot.seen()}")
        copilot.write(ESC)
    copilot.turn("DOLATER", "working")
    copilot.until(lambda: any(h.get("tool_input", {}).get("mode") == "async" for h in hooks("PostToolUse")))
    before = len(copilot.states)
    copilot.pump(2)
    works = len(copilot.states) == before and copilot.says("done", 15)
    holds("a command in the background: it works until that is over", works, copilot.seen())


def its_questions(copilot):
    asks = copilot.turn("DOTOUCH", "blocked") and copilot.said.get("kind") == "permission"
    holds("a command that must be allowed: it says so", asks, f"{copilot.said} {copilot.seen()}")
    holds("without its prompt", copilot.asks("Do you want to run"), copilot.seen())
    copilot.write("\r")
    holds("allowed: it works, and is done", copilot.says("done") and os.path.exists("made"), copilot.seen())
    asks = copilot.turn("DOASK", "blocked") and copilot.said.get("kind") == "question"
    holds("a question of its own: it says so", asks, f"{copilot.said} {copilot.seen()}")
    holds("without its prompt too", copilot.asks("Red or blue?"), copilot.seen())
    copilot.write(ESC)
    holds("left with Esc: it goes on, and is done", copilot.says("done"), copilot.seen())


def the_users_stops(copilot):
    before = len(hooks("Stop"))
    copilot.turn("DOREFUSED", "blocked")
    copilot.asks("Do you want to run")
    copilot.write(ESC)
    refused = copilot.says("idle") and not os.path.exists("refused")
    holds("refused with Esc: idle", refused, copilot.seen())
    for name, keys in [("Ctrl+C", [CTRL_C]), ("Esc twice", [ESC, ESC])]:
        copilot.turn("DOLONG", "working")
        copilot.pump(2)
        for key in keys:
            copilot.write(key)
            copilot.pump(0.1)
        holds(f"a turn stopped with {name}: idle", copilot.says("idle", 5), copilot.seen())
        holds("its prompt is there again", box(copilot.screen()) is not None, copilot.seen())
        # A turn that had not answered gives its prompt back.
        copilot.write(CTRL_U)
    holds("and no hook", len(hooks("Stop")) == before, hooks()[-4:])
    holds("a full quota: an error", copilot.turn("DOQUOTA", "error"), copilot.seen())
    holds("and no hook of a turn's end", len(hooks("Stop")) == before, hooks()[-4:])


def it_goes_on(copilot, session):
    os.kill(copilot.pid, signal.SIGHUP)
    copilot.ended()
    ended = last("SessionEnd")
    holds("its terminal closed: a hook", (ended.get("session_id"), ended.get("reason")) == (session, "user_exit"), ended)
    copilot = Copilot("--session-id", session)
    holds("it can go on in the session", copilot.says("idle") and copilot.rests(), copilot.seen())
    copilot.turn("after a close")
    again = last("SessionStart")
    holds("which is the same", (again.get("session_id"), again.get("source")) == (session, "resume"), again)
    copilot.turn("DOSLEEP", "working")
    copilot.until(lambda: "sleep 20" in copilot.screen(), 5)
    copilot.kill()
    answer(SessionStart={"additionalContext": "At a start"})
    copilot = Copilot("--session-id", session, "-i", "go on")
    holds("killed: it goes on, with a prompt", copilot.asked("go on") and copilot.says("done"), copilot.seen())
    again = last("SessionStart")
    holds("in the same session", (again.get("session_id"), again.get("source")) == (session, "resume"), again)
    holds("the model is told what a start's hook says", heard("At a start"))
    return copilot


def it_ends(copilot, session):
    before = len(hooks("SessionEnd"))
    copilot.types("/clear")
    cleared = copilot.until(lambda: len(hooks("SessionEnd")) > before)
    holds("/clear ends the session", cleared and last("SessionEnd").get("session_id") == session, copilot.seen())
    copilot.turn("after clear")
    now = last("SessionStart").get("session_id")
    holds("and the next prompt has a new one", now not in (session, None), now)
    copilot.types("/exit")
    copilot.ended()
    ended = (copilot.status, last("SessionEnd").get("session_id"), last("SessionEnd").get("reason"))
    holds("ended by the user: status 0, and a hook", ended == (0, now, "user_exit"), f"{ended} {copilot.seen()}")
    new = str(uuid.uuid4())
    copilot = Copilot("--session-id", new, "-i", "with an id")
    copilot.asked("with an id")
    first = last("SessionStart")
    holds("an id that it does not know: a new session", (first.get("session_id"), first.get("source")) == (new, "new"), first)
    copilot.kill()


def hooks_that_fail():
    for name, hook in [("is missing", "exec /no/such/hook"), ("fails", "exit 2")]:
        copilot = Copilot("-i", "DOECHO", KODARE_HOOK=hook)
        asked = f"a hook that {name}"
        done = copilot.says("done") and copilot.turn(asked)
        holds(f"{asked}: the tool and the prompt go on", done and "Done." in copilot.screen(), copilot.seen())
        copilot.kill()


def without_colours():
    copilot = Copilot(NO_COLOR="1")
    holds("without colours: its prompt is empty", copilot.says("idle") and copilot.rests(), copilot.seen())
    copilot.keys("a draft")
    holds("without colours: a begun text is seen", box(copilot.screen()) == " a draft", copilot.seen())
    copilot.write("\r")
    copilot.asked("a draft")
    copilot.says("done")
    asks = copilot.turn("DOASK", "blocked") and copilot.asks("Red or blue?")
    holds("without colours: it asks without its prompt", asks, copilot.seen())
    copilot.kill()


def main():
    the_rule()
    version()
    copilot = Copilot("-i", "hello")
    the_folder(copilot)
    session = the_hooks()
    the_prompt(copilot)
    its_tools(copilot)
    its_questions(copilot)
    the_users_stops(copilot)
    copilot = it_goes_on(copilot, session)
    it_ends(copilot, session)
    hooks_that_fail()
    without_colours()


run(main, "/box/agent-compat/chatmodel.py", "/box/compat/answers.json")
