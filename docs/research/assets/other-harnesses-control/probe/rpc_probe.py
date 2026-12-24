"""Drive `pi --mode rpc` from a plan and record every JSONL record: {t, dir, msg}.
Usage: python3 rpc_probe.py <out.jsonl> <plan.json> -- pi --mode rpc ..."""
import json, subprocess, sys, threading, time, queue

out_path, plan_path = sys.argv[1], sys.argv[2]
command = sys.argv[sys.argv.index("--") + 1:]
plan = json.load(open(plan_path))
start = time.time()
out = open(out_path, "w")
process = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, cwd=plan["cwd"])
inbox = queue.Queue()
ui_answer = {"confirmed": True}

def log(direction, msg):
    out.write(json.dumps({"t": int((time.time() - start) * 1000), "dir": direction, "msg": msg}) + "\n")
    out.flush()

def send(msg):
    log("client->pi", msg)
    process.stdin.write(json.dumps(msg).encode() + b"\n")
    process.stdin.flush()

def reader():
    for line in iter(process.stdout.readline, b""):
        msg = json.loads(line)
        log("pi->client", msg)
        if msg.get("type") == "extension_ui_request" and msg["method"] in ("confirm", "select", "input", "editor"):
            send({"type": "extension_ui_response", "id": msg["id"], **ui_answer})
        inbox.put(msg)

threading.Thread(target=reader, daemon=True).start()

def wait(predicate, timeout=120):
    end = time.time() + timeout
    while time.time() < end:
        try:
            msg = inbox.get(timeout=1)
        except queue.Empty:
            continue
        if predicate(msg):
            return msg
    print("timeout")

counter = 0
for step in plan["steps"]:
    print("step", json.dumps(step))
    if "ui" in step:
        ui_answer = step["ui"]
    if "send" in step:
        counter += 1
        msg = {"id": f"req-{counter}", **step["send"]}
        send(msg)
        if step.get("until") == "settled":
            wait(lambda m: m.get("type") == "agent_settled")
        elif step.get("until"):
            wait(lambda m: m.get("type") == step["until"])
        else:
            wait(lambda m: m.get("type") == "response" and m.get("id") == msg["id"])
    if "waitFor" in step:
        wait(lambda m: m.get("type") == step["waitFor"])
    if "sleep" in step:
        time.sleep(step["sleep"])

process.stdin.close()
process.wait(timeout=30)
print("exit", process.returncode, "PROBE-DONE")
