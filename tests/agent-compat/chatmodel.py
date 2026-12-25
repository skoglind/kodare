"""A made-up model on 127.0.0.1 that speaks OpenAI's chat completions: no model, no account.

    python3 -I chatmodel.py <port> <log> <answers.json>

A keyword in the user's last message gives the answer, a tool's call or an error; after a tool's result it is "Done.". Each
request's body is a line of <log>.
"""
import json
import sys
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT, LOG = int(sys.argv[1]), sys.argv[2]
with open(sys.argv[3]) as answers:
    TOOLS, ERRORS = json.load(answers).values()


def asked(body):
    """The keyword of the last message of the user's that has one, and whether a tool's result came after it."""
    after = False
    for message in reversed(body.get("messages") or []):
        content = message.get("content")
        text = content if isinstance(content, str) else "\n".join(p.get("text", "") for p in content or [])
        after |= message["role"] == "tool"
        if message["role"] == "user":
            word = next((w for w in [*TOOLS, *ERRORS, "DOLONG"] if w in text), None)
            if word or not text.startswith("Kodare: "):
                return word, after
    return None, after


class Api(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *_):
        pass

    def answer(self, body, code=200):
        data = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        self.answer({"object": "list", "data": []})

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers.get("content-length") or 0)) or b"{}")
        with open(LOG, "a") as log:
            log.write(json.dumps(body) + "\n")
        # Without tools it asks for a title.
        word, after = asked(body) if body.get("tools") else (None, False)
        if word in ERRORS:
            code, error = ERRORS[word]
            return self.answer({"error": error}, code)
        self.send_response(200)
        self.send_header("content-type", "text/event-stream")
        self.send_header("connection", "close")
        self.end_headers()
        self.close_connection = True
        try:
            self.stream(word, after, body.get("model"))
        except (BrokenPipeError, ConnectionResetError):
            pass

    def stream(self, word, after, model):
        base = {"id": "c" + uuid.uuid4().hex[:8], "object": "chat.completion.chunk", "created": int(time.time()), "model": model}

        def part(delta, finish=None):
            choice = {"index": 0, "delta": delta, "finish_reason": finish}
            self.wfile.write(f"data: {json.dumps({**base, 'choices': [choice]})}\n\n".encode())
            self.wfile.flush()

        part({"role": "assistant", "content": ""})
        if word in TOOLS and not after:
            name, arguments = TOOLS[word]
            function = {"name": name, "arguments": json.dumps(arguments)}
            part({"tool_calls": [{"index": 0, "id": "call_" + uuid.uuid4().hex[:10], "type": "function", "function": function}]})
            part({}, "tool_calls")
        else:
            for _ in range(12 if word == "DOLONG" else 0):
                part({"content": "more "})
                time.sleep(1)
            part({"content": "Done." if after else "OK"})
            part({}, "stop")
        usage = {"prompt_tokens": 1000, "completion_tokens": 20, "total_tokens": 1020}
        self.wfile.write(f"data: {json.dumps({**base, 'choices': [], 'usage': usage})}\n\ndata: [DONE]\n\n".encode())


ThreadingHTTPServer(("127.0.0.1", PORT), Api).serve_forever()
