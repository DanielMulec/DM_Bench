"""Drive `codex app-server` (JSON-RPC 2.0 without the "jsonrpc" member, one object per line)
from a plan and record every message: {t, dir, msg}.
Usage: python3 codex_probe.py <out.jsonl> <plan.json> -- codex app-server"""
import json, subprocess, sys, threading, time, queue

out_path, plan_path = sys.argv[1], sys.argv[2]
command = sys.argv[sys.argv.index("--") + 1:]
plan = json.load(open(plan_path))
start = time.time()
out = open(out_path, "w")
process = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, cwd=plan["cwd"])
inbox = queue.Queue()
state = {"thread": None, "turn": None, "decision": "accept"}
lock = threading.Lock()

def log(direction, msg):
    with lock:
        out.write(json.dumps({"t": int((time.time() - start) * 1000), "dir": direction, "msg": msg}) + "\n")
        out.flush()

def send(msg):
    log("client->codex", msg)
    process.stdin.write(json.dumps(msg).encode() + b"\n")
    process.stdin.flush()

def reader():
    for line in iter(process.stdout.readline, b""):
        msg = json.loads(line)
        log("codex->client", msg)
        if msg.get("method") and "id" in msg:
            if msg["method"].endswith("requestApproval"):
                send({"id": msg["id"], "result": {"decision": state["decision"]}})
            else:
                send({"id": msg["id"], "error": {"code": -32601, "message": "not handled by probe"}})
        inbox.put(msg)

threading.Thread(target=reader, daemon=True).start()

def wait(predicate, timeout=150):
    end = time.time() + timeout
    while time.time() < end:
        try:
            msg = inbox.get(timeout=1)
        except queue.Empty:
            continue
        if predicate(msg):
            return msg
    print("timeout")

def fill(value):
    if value == "$thread":
        return state["thread"]
    if value == "$turn":
        return state["turn"]
    if value == "$saved":
        return open(plan["threadFile"]).read().strip()
    if value == "$project":
        return plan["cwd"]
    if isinstance(value, dict):
        return {k: fill(v) for k, v in value.items()}
    if isinstance(value, list):
        return [fill(v) for v in value]
    return value

counter = 0
for step in plan["steps"]:
    print("step", json.dumps(step)[:200])
    if "decision" in step:
        state["decision"] = step["decision"]
    if "method" in step:
        counter += 1
        send({"method": step["method"], "id": counter, "params": fill(step.get("params", {}))})
        response = wait(lambda m: m.get("id") == counter and "method" not in m)
        result = (response or {}).get("result") or {}
        if "thread" in result:
            state["thread"] = result["thread"]["id"]
            if step.get("save"):
                open(plan["threadFile"], "w").write(state["thread"])
        if "turn" in result:
            state["turn"] = result["turn"]["id"]
        if step["method"] == "initialize":
            send({"method": "initialized", "params": {}})
    if step.get("until") == "completed":
        wait(lambda m: m.get("method") == "turn/completed" and m["params"]["threadId"] == state["thread"])
    elif step.get("until"):
        wait(lambda m: m.get("method") == "item/started" and m["params"]["item"]["type"] == step["until"])
    if "sleep" in step:
        time.sleep(step["sleep"])

time.sleep(1)
process.stdin.close()
process.wait(timeout=30)
print("exit", process.returncode, "PROBE-DONE")
