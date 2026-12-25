"""opencode 2.6.7 as it was recorded: its version, its server and its window. It works in `.fake` of its folder, where the test says
what happens (`do`: a part of the recording, or an order of its own) and reads what it was given. The sessions are in $FAKE_DATA, as
the real one's servers share a database."""
import base64, http.client, json, os, queue, select, signal, sys, threading, time, tty
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ME, DATA = os.path.join(os.getcwd(), ".fake"), os.environ.get("FAKE_DATA", "")
PASSWORD = os.environ.get("OPENCODE_PASSWORD", "")
AUTH = "Basic " + base64.b64encode(f"opencode:{PASSWORD}".encode()).decode()
now = lambda: int(time.time() * 1000)


def note(name, value):
    os.makedirs(ME, exist_ok=True)
    with open(os.path.join(ME, name), "a") as f:
        f.write(json.dumps(value) + "\n")


def started(what):
    env = {name: os.environ[name] for name in ["OPENCODE_DISABLE_PROJECT_CONFIG"] if name in os.environ}
    note(what, {"args": sys.argv[1:], "pid": os.getpid(), "password": PASSWORD, "env": env})


class Server:
    def __init__(self):
        self.lock, self.streams, self.running, self.asks = threading.RLock(), [], set(), {}
        lines = [json.loads(line) for line in open(os.environ["FAKE_EVENTS"])]
        self.parts = lambda name: [line["event"] for line in lines if line["part"] == name]
        self.last = None

    def file(self, id): return os.path.join(DATA, id + ".json")

    def session(self, id):
        try: return json.load(open(self.file(id)))
        except OSError: return None

    def save(self, id, **what):
        session = self.session(id) or {"id": id, "time": {"created": now()}}
        session["time"].update(what.pop("time", {}))
        session.update(what)
        with open(self.file(id) + ".new", "w") as f: json.dump(session, f)
        os.rename(self.file(id) + ".new", self.file(id))

    def emit(self, type, data, **more):
        with self.lock:
            id = data.get("sessionID") or data.get("form", {}).get("sessionID")
            if type == "session.created": self.save(id, parentID=data.get("parentID"))
            if type == "session.execution.started": self.running.add(id); self.save(id, time={"busy": now()})
            if type == "permission.asked": self.asks[data["id"]] = ("permission", id)
            if type == "form.created": self.asks[data["form"]["id"]] = ("form", id)
            self.asks.pop(data.get("requestID") or data.get("id"), None) if type.endswith(("replied", "cancelled")) else None
            for end in ("succeeded", "failed", "interrupted"):
                if type == "session.execution." + end:
                    self.running.discard(id); self.save(id, outcome=end, time={"idle": now() + 1})
            for stream in self.streams: stream.put({"id": "evt_x", "created": now(), **more, "type": type, "data": data})

    def play(self, part):
        for event in self.parts(part):
            text = json.dumps(event["data"]).replace("ses_kodare", self.last or "ses_kodare")
            self.emit(event["type"], json.loads(text))

    def give(self, id, kind, payload, message, wakes):
        with self.lock:
            self.last = id
            self.emit("session.inbox.enqueued", {"inboxID": message, "sessionID": id, "item": {"type": kind, "payload": payload, "delivery": "steer"}})
            if wakes and id not in self.running:
                self.emit("session.execution.started", {"sessionID": id})
                self.emit("session.inbox.delivered", {"sessionID": id, "inboxID": message})

    def order(self, what):
        if what == "cut":
            with self.lock: streams, self.streams = self.streams, []
            for stream in streams: stream.put(None)
        elif what == "die": os._exit(9)
        elif what.startswith("hide "):  # nobody hears of it
            with self.lock:
                streams, self.streams = self.streams, []
                self.play(what[5:])
                self.streams = streams
        else: self.play(what)


def serve():
    started("servers")
    mode = os.environ.get("FAKE_SERVER", "")
    server, given = Server(), set()

    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"
        def log_message(self, *_): pass

        def answer(self, code, value=None):
            body = b"" if value is None else json.dumps(value).encode()
            self.send_response(code); self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)

        def do_GET(self): self.route(None)

        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"{}")
            note("calls", {"path": self.path, "body": body})
            self.route(body)

        def route(self, body):
            if self.headers.get("Authorization") != AUTH: return self.answer(401)
            path = self.path.strip("/").split("/")[1:]
            if path == ["event"]: return self.events()
            if path == ["session"] and body is not None:
                if server.session(body["id"]) is None: server.emit("session.created", {"sessionID": body["id"], "location": body["location"]})
                return self.answer(200, {"data": server.session(body["id"])})
            if path == ["session", "active"]: return self.answer(200, {"data": {id: {"type": "running"} for id in server.running}})
            id, what = path[1], (path[2:] or [""])[0]
            if server.session(id) is None: return self.answer(404)
            if body is None and what in ("permission", "form"):
                return self.answer(200, {"data": [{"id": ask} for ask, of in server.asks.items() if of == (what, id)]})
            if body is None: return self.answer(200, {"data": server.session(id)})
            message = body.get("id") or f"msg_{now()}"
            if message not in given:
                given.add(message)
                kind = "user" if what == "prompt" else what
                server.give(id, kind, {"text": body["text"]}, message, body.get("resume", True))
            if server.lose: server.lose -= 1; self.close_connection = True; return
            self.answer(200, {"data": {"id": message}})

        def events(self):
            stream = queue.Queue()
            stream.put({"id": "evt_x", "type": "server.connected", "data": {}})
            with server.lock: server.streams.append(stream)
            self.send_response(200); self.send_header("Content-Type", "text/event-stream"); self.send_header("Transfer-Encoding", "chunked"); self.end_headers()
            self.close_connection = True
            while (event := stream.get()) is not None:
                data = f"data: {json.dumps(event)}\n\n".encode()
                self.wfile.write(b"%x\r\n%s\r\n" % (len(data), data)); self.wfile.flush()

    server.lose = int(mode[5:]) if mode.startswith("lose ") else 0
    web = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    web.daemon_threads = True
    threading.Thread(target=web.serve_forever, daemon=True).start()
    print(json.dumps({"url": f"http://127.0.0.1:{web.server_port}"}), flush=True)

    def orders():
        at = lambda name: os.path.join(ME, name)
        while True:
            time.sleep(0.01)
            if not os.path.exists(at("do")): continue
            what = open(at("do")).read()
            os.remove(at("do"))
            server.order(what)
            open(at("did"), "w").close()

    threading.Thread(target=orders, daemon=True).start()
    sys.stdin.read()  # it ends with its stdin, and leaves what it cut as if it still worked
    if mode == "stubborn": time.sleep(60)


def window():
    started("windows")
    if "--server" in sys.argv:
        url, session = (sys.argv[sys.argv.index(name) + 1] for name in ("--server", "--session"))
        web = http.client.HTTPConnection(url.removeprefix("http://"), timeout=5)
        web.request("GET", f"/api/session/{session}", headers={"Authorization": AUTH})
        print("window of", session, web.getresponse().status, end="\r\n", flush=True)
    else: print("window alone", end="\r\n", flush=True)
    tty.setraw(0)
    while True:
        keys = os.read(0, 1000)
        if keys in (b"", b"\x03"): break
        note("keys", keys.decode())


arguments = sys.argv[1:]
version = os.environ.get("FAKE_VERSION", "2.6.7")
if arguments == ["--version"]: print("opencode v" + version)
elif arguments == ["--help"]: print("  --standalone" if version.startswith("2") else "  --prompt")
elif arguments[:1] == ["serve"]: serve()
else: window()
