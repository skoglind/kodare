"""A made-up OpenAI Responses API on 127.0.0.1: no model, no account.

    python3 -I fakeapi.py <port> <log>

A keyword in the user's last message gives the answer; after a tool's result it is "Done.". Each request's body is a line of
<log>. The limits are made up too, in the headers that ChatGPT's own backend uses.
"""
import json
import sys
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT, LOG = int(sys.argv[1]), sys.argv[2]
ASK = {"sandbox_permissions": "require_escalated", "justification": "May I do this?"}
TOOLS = {
    "DOBASH": ("", "exec_command", {"cmd": "echo made"}),
    "DOSLEEP": ("", "exec_command", {"cmd": "sleep 20", "yield_time_ms": 30000}),
    "DOASK": ("", "exec_command", {"cmd": "touch /home/box/outside.txt", **ASK}),
    "DOAGENT": ("multi_agent_v1", "spawn_agent", {"message": "look around"}),
}


def asked(body):
    """The user's last own message, and whether a tool's result came after it."""
    last, after = "", False
    for item in body.get("input") or []:
        if item.get("type", "message") == "message" and item.get("role") == "user":
            content = item.get("content")
            text = content if isinstance(content, str) else "\n".join(p.get("text", "") for p in content or [])
            if not text.lstrip().startswith("<"):
                last, after = text, False
        elif str(item.get("type")).endswith("_output"):
            after = True
    return last, after


class Api(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *_):
        pass

    def answer(self, body, code=200, headers=()):
        data = json.dumps(body).encode()
        self.send_response(code)
        for name, value in [*headers, ("content-type", "application/json"), ("content-length", str(len(data)))]:
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        self.answer({"object": "list", "data": [], "models": []}, 200 if "models" in self.path else 404)

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers.get("content-length") or 0)) or b"{}")
        with open(LOG, "a") as log:
            log.write(json.dumps(body) + "\n")
        if "/responses" not in self.path:
            return self.answer({})
        text, after = asked(body)
        now = int(time.time())
        full = "DOQUOTA" in text
        limits = [
            ("x-codex-primary-used-percent", "100" if full else "42"),
            ("x-codex-primary-window-minutes", "300"),
            ("x-codex-primary-reset-at", str(now + 3600)),
            ("x-codex-secondary-used-percent", "17"),
            ("x-codex-secondary-window-minutes", "10080"),
            ("x-codex-secondary-reset-at", str(now + 400000)),
        ]
        if full:
            error = {"type": "usage_limit_reached", "message": "Made up", "plan_type": "plus", "resets_at": now + 3600}
            return self.answer({"error": error}, 429, limits)
        self.send_response(200)
        for name, value in [*limits, ("content-type", "text/event-stream"), ("connection", "close")]:
            self.send_header(name, value)
        self.end_headers()
        self.close_connection = True
        try:
            self.stream(text, after)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def event(self, kind, **more):
        self.wfile.write(f"event: {kind}\ndata: {json.dumps({'type': kind, **more})}\n\n".encode())
        self.wfile.flush()

    def stream(self, text, after):
        response = "resp_" + uuid.uuid4().hex[:16]
        self.event("response.created", response={"id": response, "status": "in_progress"})
        if "DOLONG" in text:
            time.sleep(12)
        tool = next((TOOLS[key] for key in TOOLS if key in text), None)
        if tool and not after:
            space, name, arguments = tool
            call = "call_" + uuid.uuid4().hex[:12]
            item = {"type": "function_call", "id": "fc_" + call, "call_id": call, "name": name}
            item |= {"arguments": json.dumps(arguments), **({"namespace": space} if space else {})}
        else:
            said = "Done." if after else "OK"
            item = {"type": "message", "id": "msg_" + response[5:], "role": "assistant", "status": "completed"}
            item["content"] = [{"type": "output_text", "text": said, "annotations": []}]
            begun = {**item, "status": "in_progress", "content": []}
            self.event("response.output_item.added", output_index=0, item=begun)
            self.event("response.output_text.delta", item_id=item["id"], output_index=0, content_index=0, delta=said)
        self.event("response.output_item.done", output_index=0, item=item)
        usage = {"input_tokens": 1000, "input_tokens_details": {"cached_tokens": 400}, "output_tokens": 20}
        usage |= {"output_tokens_details": {"reasoning_tokens": 5}, "total_tokens": 1020}
        self.event("response.completed", response={"id": response, "status": "completed", "output": [item], "usage": usage})


ThreadingHTTPServer(("127.0.0.1", PORT), Api).serve_forever()
