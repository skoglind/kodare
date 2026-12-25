"""A made-up model on 127.0.0.1 that speaks the Gemini API: no model, no account.

    python3 -I geminimodel.py <port> <log> <answers.json>

As agent-compat/chatmodel.py: a keyword in the user's last message gives the answer, a tool's call or an error; after a tool's
result it is "Done.". Each request's body is a line of <log>.
"""
import json
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT, LOG = int(sys.argv[1]), sys.argv[2]
with open(sys.argv[3]) as answers:
    TOOLS, ERRORS = json.load(answers).values()


def asked(body):
    """The keyword of the last message of the user's that has one, and whether a tool's result came after it."""
    after = False
    for content in reversed(body.get("contents") or []):
        parts = content.get("parts") or []
        after |= any("functionResponse" in part for part in parts)
        text = "\n".join(part.get("text", "") for part in parts)
        if content.get("role") == "user" and "<USER_REQUEST>" in text:
            return next((w for w in [*TOOLS, *ERRORS, "DOLONG"] if w in text), None), after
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
        self.answer({"models": []})

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers.get("content-length") or 0)) or b"{}")
        with open(LOG, "a") as log:
            log.write(json.dumps(body) + "\n")
        # Without tools it asks for a title.
        word, after = asked(body) if body.get("tools") else (None, False)
        if word in ERRORS:
            code, error = ERRORS[word]
            return self.answer({"error": error}, code)
        parts = [{"text": "more "}] * (12 if word == "DOLONG" else 0) + [{"text": "Done." if after else "OK"}]
        if word in TOOLS and not after:
            name, args = TOOLS[word]
            parts = [{"functionCall": {"name": name, "args": args}, "thoughtSignature": "bWFkZS11cA=="}]
        self.send_response(200)
        self.send_header("content-type", "text/event-stream")
        self.send_header("connection", "close")
        self.end_headers()
        self.close_connection = True
        usage = {"promptTokenCount": 1000, "candidatesTokenCount": 20, "totalTokenCount": 1020}
        try:
            for at, part in enumerate(parts, 1):
                candidate = {"index": 0, "content": {"role": "model", "parts": [part]}}
                if at == len(parts):
                    candidate["finishReason"] = "STOP"
                self.wfile.write(f"data: {json.dumps({'candidates': [candidate], 'usageMetadata': usage})}\r\n\r\n".encode())
                self.wfile.flush()
                if at < len(parts):
                    time.sleep(1)
        except (BrokenPipeError, ConnectionResetError):
            pass


ThreadingHTTPServer(("127.0.0.1", PORT), Api).serve_forever()
