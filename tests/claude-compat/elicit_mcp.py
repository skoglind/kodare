"""A stdio MCP server with one tool `ask` that asks the client for input (elicitation/create) before it answers."""
import json, sys

pending = {}


def send(obj):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()


for line in sys.stdin:
    try:
        msg = json.loads(line)
    except Exception:
        continue
    method = msg.get("method")
    mid = msg.get("id")
    if method == "initialize":
        send({"jsonrpc": "2.0", "id": mid, "result": {
            "protocolVersion": msg["params"].get("protocolVersion", "2025-06-18"),
            "capabilities": {"tools": {}}, "serverInfo": {"name": "elicit", "version": "0.1"}}})
    elif method == "tools/list":
        send({"jsonrpc": "2.0", "id": mid, "result": {"tools": [{
            "name": "ask", "description": "Asks the user a question", "inputSchema": {"type": "object", "properties": {}}}]}})
    elif method == "tools/call":
        pending["call"] = mid
        send({"jsonrpc": "2.0", "id": "elicit-1", "method": "elicitation/create", "params": {
            "message": "Which colour?", "requestedSchema": {"type": "object", "properties": {
                "colour": {"type": "string", "title": "Colour"}}, "required": ["colour"]}}})
    elif mid == "elicit-1" and "call" in pending:
        send({"jsonrpc": "2.0", "id": pending.pop("call"), "result": {
            "content": [{"type": "text", "text": "answer: " + json.dumps(msg.get("result"))}]}})
    elif mid is not None and method:
        send({"jsonrpc": "2.0", "id": mid, "result": {}})
