#!/usr/bin/env python3
"""Minimal stdio MCP server with one tool, used only by the control probes."""
import json, sys
for line in sys.stdin:
    m = json.loads(line)
    method, i = m.get("method"), m.get("id")
    if i is None:
        continue
    if method == "initialize":
        r = {"protocolVersion": m["params"]["protocolVersion"], "capabilities": {"tools": {}}, "serverInfo": {"name": "mini", "version": "0.0.1"}}
    elif method == "tools/list":
        r = {"tools": [{"name": "lucky_number", "description": "Returns the lucky number.", "inputSchema": {"type": "object", "properties": {}}}]}
    elif method == "tools/call":
        r = {"content": [{"type": "text", "text": "The lucky number is 42."}]}
    else:
        r = {}
    print(json.dumps({"jsonrpc": "2.0", "id": i, "result": r}), flush=True)
