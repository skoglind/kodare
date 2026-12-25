import json, sys, os, time
data = sys.stdin.read()
try:
    j = json.loads(data)
except Exception:
    j = {"raw": data[:200]}
keep = {k: j.get(k) for k in ("hook_event_name", "source", "reason", "via", "notification_type", "agent_id",
                              "prompt_id", "session_id", "mode", "tool_name", "trigger", "agent_type", "message", "action", "background_tasks", "session_crons", "stop_hook_active",
                              "error", "requested_model") if k in j}
with open(os.environ["HOOKLOG"], "a") as f:
    f.write(json.dumps({"t": time.time(), "ev": keep, "claude_pid": os.environ.get("CLAUDE_PID"),
                        "ppid": os.getppid()}) + "\n")
