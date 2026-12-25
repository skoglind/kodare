"""A fake Anthropic Messages API on 127.0.0.1 for compatibility checks: no model, no cost, no credentials.

The reply depends on the last user message: it contains a keyword -> a scripted tool_use; a tool_result -> "Done.";
otherwise the text "OK". Every request is logged (path, model, keyword) to <log>.
Usage: python3 -I fakeapi.py <port> <log>
"""
import json, re, sys, time, uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT, LOG = int(sys.argv[1]), sys.argv[2]

TOOLS = {
    "DOBASH": ("Bash", {"command": "touch made-by-fake.txt", "description": "Create a file"}),
    "DOSLEEP": ("Bash", {"command": "sleep 20", "description": "Sleep"}),
    "DOFALSE": ("Bash", {"command": "exit 3", "description": "Fail"}),
    "DOHEAVY": ("Bash", {"command": "make --version", "description": "Something heavy"}),
    "DONEST": ("Bash", {"command": "claude -p 'say hi'", "description": "Run a nested claude"}),
    # In plan mode; the plan is the text before the call.
    "DOPLAN": ("ExitPlanMode", {}),
    "DOAGENT": ("Agent", {"description": "Look around", "prompt": "SUBAGENT list files", "subagent_type": "general-purpose"}),
    "DOTASK": ("Task", {"description": "Look around", "prompt": "SUBAGENT list files", "subagent_type": "general-purpose"}),
    "DOASK": ("AskUserQuestion", {"questions": [{"question": "Pick one?", "header": "Pick", "multiSelect": False,
                                                  "options": [{"label": "Alpha", "description": "first"},
                                                              {"label": "Beta", "description": "second"}]}]}),
    "DOMCP": ("mcp__elicit__ask", {}),
    # Agents that end in an API error, and a workflow of three agents.
    # A command in the background, a wake-up and a schedule.
    "DOBG": ("Bash", {"command": "sleep 5", "description": "Wait", "run_in_background": True}),
    "DOWAKE": ("ScheduleWakeup", {"delaySeconds": 60, "prompt": "go on", "reason": "a test", "noop": True}),
    "DOCRON": ("CronCreate", {"cron": "*/5 * * * *", "prompt": "look again", "recurring": True}),
    "DOCRASH": ("Agent", {"description": "Crash", "prompt": "SUBAGENT SUBFAIL", "subagent_type": "general-purpose"}),
    "DOFLOW": ("Workflow", {"script": "export const meta = { name: 'three', description: 'Three agents' }\n"
                                      "return await parallel([1, 2, 3].map((n) => () => agent('SUBAGENT DOLONG ' + n)))"}),
}


def last_user(body):
    msgs = body.get("messages") or []
    for m in reversed(msgs):
        if m.get("role") != "user":
            continue
        c = m.get("content")
        if isinstance(c, str):
            return c, False
        texts, result = [], False
        for b in c or []:
            if b.get("type") == "tool_result":
                result = True
            if b.get("type") == "text":
                texts.append(b.get("text", ""))
        return "\n".join(texts), result
    return "", False


class H(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    def do_GET(self):
        self.send_response(200)
        body = b"{}"
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_HEAD(self):
        self.do_GET()

    def do_POST(self):
        n = int(self.headers.get("content-length") or 0)
        raw = self.rfile.read(n)
        try:
            body = json.loads(raw or b"{}")
        except Exception:
            body = {}
        text, result = last_user(body)
        tool = None
        for k, v in TOOLS.items():
            # only the keyword at the start of the user's own last line counts (not system reminders)
            if any(line.strip().startswith(k) for line in text.splitlines()):
                tool = v
        fail = "SUBFAIL" in text and "SUBAGENT" in text
        with open(LOG, "a") as f:
            f.write(json.dumps({"t": time.time(), "path": self.path, "model": body.get("model"),
                                "stream": body.get("stream"), "tool": tool[0] if tool else None,
                                "result": result, "head": text[-120:]}) + "\n")
        if "count_tokens" in self.path:
            return self.json({"input_tokens": 10})
        if not self.path.startswith("/v1/messages"):
            return self.json({})
        if fail:
            self.send_response(400)
            b = json.dumps({"type": "error", "error": {"type": "invalid_request_error", "message": "made to fail"}}).encode()
            self.send_header("content-type", "application/json")
            self.send_header("content-length", str(len(b)))
            self.end_headers()
            return self.wfile.write(b)
        model = body.get("model", "claude-fake")
        if tool:
            content = [{"type": "tool_use", "id": "toolu_" + uuid.uuid4().hex[:20], "name": tool[0], "input": tool[1]}]
            if tool[0] == "ExitPlanMode":
                content.insert(0, {"type": "text", "text": "1. Do nothing.\n2. Stop."})
            stop = "tool_use"
        else:
            content = [{"type": "text", "text": "Done." if result else "OK"}]
            if "DOLONG" in text or re.search(rb"SUBAGENT DOLONG \d", raw):
                time.sleep(6)
            stop = "end_turn"
        usage = {"input_tokens": 10, "output_tokens": 2, "cache_creation_input_tokens": 0, "cache_read_input_tokens": 0}
        mid = "msg_" + uuid.uuid4().hex[:20]
        if not body.get("stream"):
            return self.json({"id": mid, "type": "message", "role": "assistant", "model": model, "content": content,
                              "stop_reason": stop, "stop_sequence": None, "usage": usage})
        self.send_response(200)
        self.send_header("content-type", "text/event-stream")
        self.send_header("cache-control", "no-cache")
        self.send_header("connection", "close")
        self.end_headers()

        def ev(name, data):
            self.wfile.write(f"event: {name}\ndata: {json.dumps(data)}\n\n".encode())
            self.wfile.flush()

        ev("message_start", {"type": "message_start", "message": {"id": mid, "type": "message", "role": "assistant",
                                                                  "model": model, "content": [], "stop_reason": None,
                                                                  "stop_sequence": None, "usage": usage}})
        for i, b in enumerate(content):
            if b["type"] == "text":
                ev("content_block_start", {"type": "content_block_start", "index": i,
                                           "content_block": {"type": "text", "text": ""}})
                ev("content_block_delta", {"type": "content_block_delta", "index": i,
                                           "delta": {"type": "text_delta", "text": b["text"]}})
            else:
                ev("content_block_start", {"type": "content_block_start", "index": i,
                                           "content_block": {"type": "tool_use", "id": b["id"], "name": b["name"],
                                                             "input": {}}})
                ev("content_block_delta", {"type": "content_block_delta", "index": i,
                                           "delta": {"type": "input_json_delta", "partial_json": json.dumps(b["input"])}})
            ev("content_block_stop", {"type": "content_block_stop", "index": i})
        ev("message_delta", {"type": "message_delta", "delta": {"stop_reason": stop, "stop_sequence": None},
                             "usage": {"output_tokens": 2}})
        ev("message_stop", {"type": "message_stop"})
        self.close_connection = True

    def json(self, obj):
        b = json.dumps(obj).encode()
        self.send_response(200)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(b)))
        self.end_headers()
        self.wfile.write(b)


ThreadingHTTPServer(("127.0.0.1", PORT), H).serve_forever()
