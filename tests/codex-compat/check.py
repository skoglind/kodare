"""Run by check.sh in its box: says of each thing Kodare takes for granted of Codex whether it holds. What Kodare does with it:
`src-tauri/crates/kodare-terminals/src/agent/codex.rs`."""
import json
import os
import subprocess
import sys

sys.path.insert(0, "/box/agent-compat")
from agent import TOLD, Agent, answer, heard, holds, hooks, last, lines, run

CONFIG = """model = "fake-model"
model_provider = "fake"
[projects."/box/project"]
trust_level = "trusted"
[tui]
screen_reader_detection_done = true
[model_providers.fake]
name = "Made up"
base_url = "http://127.0.0.1:18765/v1"
wire_api = "responses"
"""
GONE = "01a2aa50-282e-7db2-82bc-000000000000"


def tells(event, **what):
    """What the next hook of the event answers."""
    answer(**{event: {"hookSpecificOutput": {"hookEventName": event, **what}}})


def start(*args):
    """With Kodare's hooks."""
    with open("/box/compat/hooks.json") as file:
        return Agent("codex", "--no-daemon", *json.load(file), *args)


def queue(session, text):
    command = ["codex", "queue", "--thread", session, "--message", text]
    return subprocess.run(command, capture_output=True, timeout=20).returncode


def the_hooks(codex):
    asks = codex.until(lambda: b"id=startup/hooks" in codex.out) and codex.says("blocked", 2)
    holds("it asks the user about the hooks, and says so", asks, codex.seen())
    codex.pump(1)
    codex.keys("2")
    codex.keys("\r")
    holds("after a yes it is idle", codex.says("idle"), codex.seen())
    holds("no hook runs before the first prompt", hooks() == [], hooks())
    holds("a prompt: it works, and is done", codex.turn("hello"), codex.seen())
    events = [h["hook_event_name"] for h in hooks()]
    holds("a prompt's hooks", events == ["SessionStart", "UserPromptSubmit", "Stop"], events)
    first = last("SessionStart")
    session, transcript = first.get("session_id", ""), first.get("transcript_path") or ""
    holds("they have the terminal's environment", first.get("pty") == "t-1", first)
    name = os.path.basename(transcript)
    holds("the transcript's name", name.startswith("rollout-") and name.endswith(f"-{session}.jsonl"), name)
    return session, transcript


def its_tools(codex):
    tells("PostToolUse", additionalContext=TOLD)
    done = codex.turn("DOBASH")
    tool = last("PreToolUse")
    is_shell = tool.get("tool_name") == "Bash" and "echo made" in str(tool.get("tool_input", {}).get("command"))
    holds("a command's hooks", done and is_shell and bool(hooks("PostToolUse")), f"{tool} {codex.seen()}")
    holds("the model is told what a hook says", heard(TOLD))
    tells("PreToolUse", permissionDecision="deny", permissionDecisionReason="Kodare: too many")
    codex.turn("DOAGENT")
    refused = last("PreToolUse").get("tool_name") == "spawn_agent" and not hooks("SubagentStart")
    holds("an agent can be refused", refused, hooks()[-3:])
    codex.turn("DOAGENT")
    codex.until(lambda: hooks("SubagentStop"))
    ids = [last(of).get("agent_id") for of in ("SubagentStart", "SubagentStop")]
    holds("an agent's hooks have its id", ids[0] is not None and ids[0] == ids[1], ids)


def the_users_keys(codex):
    holds("a question: it says so", codex.turn("DOASK", "blocked"), codex.seen())
    codex.keys("\x1b")
    left = codex.says("idle") and codex.until(lambda: hooks("Interrupt"))
    holds("left with Esc: idle, and a hook", left, codex.seen())
    before = len(hooks("Interrupt"))
    codex.turn("DOLONG", "working")
    codex.pump(1)
    codex.keys("\x1b")
    stopped = codex.says("idle") and codex.until(lambda: len(hooks("Interrupt")) > before)
    holds("a turn stopped with Esc: the same", stopped, codex.seen())
    holds("a turn's end: done", codex.turn("again"), codex.seen())
    codex.keys("half a draft")
    holds("the next key: idle", codex.says("idle"), codex.seen())


def its_queue(codex, session):
    holds("queue takes a line", queue(session, TOLD) == 0)
    holds("which wakes an idle one", codex.asked(TOLD) and codex.says("done"), codex.seen())
    codex.keys("\r")
    holds("and leaves the draft", codex.asked("half a draft") and codex.says("done"), codex.seen())
    holds("queue refuses a session that is gone", queue(GONE, "x") != 0)


def its_limits(codex, transcript):
    before = len(hooks("Stop"))
    holds("a full quota: an error", codex.turn("DOQUOTA", "error"), codex.seen())
    holds("and no hook", len(hooks("Stop")) == before)
    told = [line["payload"] for line in lines(transcript) if line.get("payload", {}).get("type") == "token_count"]
    limits = next((t["rate_limits"] for t in reversed(told) if t.get("rate_limits")), {})
    five, week = limits.get("primary") or {}, limits.get("secondary") or {}
    figures = [limits.get("limit_id"), five.get("used_percent"), five.get("window_minutes"), week.get("window_minutes")]
    holds("the transcript has them", figures == ["codex", 100, 300, 10080], limits)


def it_goes_on(codex, session):
    codex.turn("DOSLEEP", "working")
    codex.until(lambda: "sleep" in json.dumps(last("PreToolUse")))
    codex.kill()
    codex = start("resume", session, "go on")
    holds("killed: it goes on, with a prompt", codex.asked("go on") and codex.says("done"), codex.seen())
    holds("and asks about the hooks no more", b"startup/hooks" not in codex.out, codex.seen())
    again = last("SessionStart")
    holds("in the same session", (again.get("session_id"), again.get("source")) == (session, "resume"), again)
    codex.keys("/quit")
    codex.keys("\r")
    codex.ended()
    ended = [h.get("reason") for h in hooks("SessionEnd")]
    holds("ended by the user: status 0, and a hook", codex.status == 0 and ended == ["other"], f"{ended} {codex.seen()}")
    codex = start("resume", GONE)
    codex.ended()
    holds("a session that is gone: it ends, with another status", codex.status not in (None, 0), codex.seen())
    codex.kill()


def main():
    os.makedirs("/home/box/.codex")
    with open("/home/box/.codex/config.toml", "w") as file:
        file.write(CONFIG)
    print(subprocess.run(["codex", "--version"], capture_output=True, text=True).stdout.strip())
    helps = subprocess.run(["codex", "--help"], capture_output=True, text=True).stdout
    holds("its help names --no-daemon", "--no-daemon" in helps)
    codex = start()
    session, transcript = the_hooks(codex)
    its_tools(codex)
    the_users_keys(codex)
    its_queue(codex, session)
    its_limits(codex, transcript)
    it_goes_on(codex, session)


run(main, "/box/compat/fakeapi.py")
