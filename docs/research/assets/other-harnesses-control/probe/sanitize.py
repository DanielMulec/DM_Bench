"""Copy captured streams into the repo assets folder with personal data removed.
Usage: python3 sanitize.py <out-dir> <assets-dir> <file>..."""
import json, os, re, socket, sys

HOME = os.path.expanduser("~")
HOST = socket.gethostname().removesuffix(".local")
OPAQUE = "<opaque provider data removed>"
REDACT_KEYS = {"email", "userId", "chatgptAccountId", "installationId", "accountId", "serverName",
               "planType", "usedPercent", "balance", "resetsAt", "workspaceName"}
REDACT_OBJECTS = {"workspaceRouting", "rateLimitResetCredits", "rateLimitsByLimitId", "rateLimitUpsell",
                  "instructionSources", "developer_instructions"}

def text(s):
    s = s.replace(HOME, "$HOME")
    s = re.sub(re.escape(HOST) + r"(\.local)?", "<host>", s)
    s = re.sub(r"[\w.+-]+@[\w-]+\.[A-Za-z]{2,}", "<email>", s)
    s = re.sub(r"Limit Remaining: \d+%( \(resets [^)]*\))?", "Limit Remaining: <redacted>", s)
    return s

def clean(o):
    if isinstance(o, str):
        return text(o)
    if isinstance(o, list):
        return [clean(v) for v in o]
    if not isinstance(o, dict):
        return o
    if o.get("method") == "mcpServer/startupStatus/updated":
        return {**o, "params": {"name": "<mcp-server>", "status": o["params"].get("status")}}
    if o.get("method") in ("hook/started", "hook/completed"):
        run = o["params"]["run"]
        return {**o, "params": {"threadId": o["params"]["threadId"], "turnId": o["params"].get("turnId"),
                                "run": {k: run.get(k) for k in ("eventName", "handlerType", "status")}}}
    out = {}
    for k, v in o.items():
        if k in REDACT_KEYS and v is not None:
            out[k] = "<redacted>"
        elif k in REDACT_OBJECTS and v:
            out[k] = "<redacted>"
        elif k in ("textSignature", "thinkingSignature") and v:
            out[k] = OPAQUE
        elif k == "tier" and isinstance(v, dict):
            out[k] = {name: "<redacted>" for name in v}
        elif k == "availableCommands":
            out[k] = f"<removed: {len(v)} commands with descriptions, includes the user's own skills>"
        elif k == "commands" and isinstance(v, list):
            out[k] = f"<removed: {len(v)} commands, includes the user's own prompt templates>"
        elif k == "sections" and o.get("role") == "system":
            out[k] = {name: "<system prompt section removed>" for name in v}
        elif k == "toolsAdded":
            out[k] = [{"name": t["name"]} for t in v]
        else:
            out[k] = clean(v)
    return out

source, target, *files = sys.argv[1:]
for name in files:
    with open(f"{source}/{name}") as f, open(f"{target}/{name}", "w") as g:
        if name.endswith(".jsonl"):
            for line in f:
                g.write(json.dumps(clean(json.loads(line)), ensure_ascii=False) + "\n")
        else:
            g.write(text(f.read()))
