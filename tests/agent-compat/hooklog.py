"""Logs a hook's message, and prints once what /tmp/answer.json has for its event."""
import json
import os
import sys

event = json.load(sys.stdin)
# Copilot CLI names every event but this one; Antigravity CLI has another word for it.
name = event.setdefault("hook_event_name", event.get("hookEventName", "SubagentStart"))
with open("/tmp/hooks.jsonl", "a") as log:
    log.write(json.dumps({"pty": os.environ.get("KODARE_PTY_ID"), **event}) + "\n")
try:
    with open("/tmp/answer.json") as file:
        answer = json.load(file).get(name)
except OSError:
    answer = None
if answer:
    os.unlink("/tmp/answer.json")
    print(json.dumps(answer))
