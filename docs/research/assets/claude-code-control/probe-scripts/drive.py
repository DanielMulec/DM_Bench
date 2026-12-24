"""Drive `claude -p` over stream-json stdin/stdout and record both directions.

Usage: python3 drive.py <scenario> [session-id]
Writes streams/<scenario>.jsonl with one {"dir", "t", "msg"} object per line:
dir "in" is what this program wrote to Claude Code's stdin, "out" is what Claude
Code wrote to stdout, "err" is a stderr line, "note" is the driver's own remark.
"""
import base64, json, os, queue, struct, subprocess, sys, threading, time, uuid, zlib

ROOT = os.path.dirname(os.path.abspath(__file__))
PROJECT = os.path.join(ROOT, "project")
CLAUDE = "/Users/<user>/.local/bin/claude"
BASE = [CLAUDE, "-p", "--input-format", "stream-json", "--output-format", "stream-json",
        "--verbose", "--setting-sources", "project,local", "--strict-mcp-config"]


class Run:
    def __init__(self, name, args, permission=None, env=None):
        self.log = open(os.path.join(ROOT, "streams", name + ".jsonl"), "w")
        self.t0 = time.time()
        self.lock = threading.Lock()
        self.q = queue.Queue()
        self.permission = permission or (lambda req: {"behavior": "allow"})
        self.session_id = None
        cmd = BASE + args
        self.note("argv: " + json.dumps(cmd))
        self.p = subprocess.Popen(cmd, cwd=PROJECT, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                  stderr=subprocess.PIPE, text=True, env={**os.environ, **(env or {})})
        threading.Thread(target=self._read, daemon=True).start()
        threading.Thread(target=self._err, daemon=True).start()

    def record(self, direction, msg):
        with self.lock:
            self.log.write(json.dumps({"dir": direction, "t": round(time.time() - self.t0, 3), "msg": msg}) + "\n")
            self.log.flush()

    def note(self, text):
        self.record("note", text)
        print(f"[{time.time() - self.t0:7.2f}] {text}"[:300], flush=True)

    def _err(self):
        for line in self.p.stderr:
            self.record("err", line.rstrip("\n"))

    def _read(self):
        for line in self.p.stdout:
            try:
                msg = json.loads(line)
            except ValueError:
                self.record("out", line.rstrip("\n"))
                continue
            self.record("out", msg)
            if msg.get("session_id"):
                self.session_id = msg["session_id"]
            if msg.get("type") == "control_request":
                self._answer(msg)
            self.q.put(msg)
        self.q.put(None)

    def _answer(self, msg):
        req = msg["request"]
        if req["subtype"] == "can_use_tool":
            body = self.permission(req)
            if body is None:  # leave unanswered
                return
            if body.get("behavior") == "allow":
                body.setdefault("updatedInput", req["input"])
            self.send({"type": "control_response", "response": {"subtype": "success", "request_id": msg["request_id"], "response": body}})
        else:
            self.send({"type": "control_response", "response": {"subtype": "error", "request_id": msg["request_id"], "error": "unsupported by probe"}})

    def send(self, msg):
        self.record("in", msg)
        self.p.stdin.write(json.dumps(msg) + "\n")
        self.p.stdin.flush()

    def control(self, request, wait=True):
        rid = "probe-" + uuid.uuid4().hex[:8]
        self.send({"type": "control_request", "request_id": rid, "request": request})
        if wait:
            m = self.until(lambda m: m.get("type") == "control_response" and m["response"].get("request_id") == rid)
            r = m and m["response"]
            self.note(f"{request['subtype']} -> {r and r['subtype']} {json.dumps(r and (r.get('response') or r.get('error')))[:200]}")
            return r
        return rid

    def user(self, content, **extra):
        self.send({"type": "user", "message": {"role": "user", "content": content}, "parent_tool_use_id": None, "session_id": "", **extra})

    def until(self, pred, timeout=180):
        end = time.time() + timeout
        while time.time() < end:
            try:
                m = self.q.get(timeout=max(0.1, end - time.time()))
            except queue.Empty:
                break
            if m is None:
                self.note("stdout closed")
                return None
            if pred(m):
                return m
        self.note("TIMEOUT waiting")
        return None

    def turn(self, text, **extra):
        self.note("turn: " + (text if isinstance(text, str) else "<blocks>"))
        self.user(text, **extra)
        return self.result()

    def result(self, timeout=180):
        m = self.until(lambda m: m.get("type") == "result", timeout)
        if m:
            self.note(f"result {m.get('subtype')} err={m.get('is_error')} cost={m.get('total_cost_usd')} :: {str(m.get('result'))[:160]!r}")
        return m

    def close(self):
        try:
            self.p.stdin.close()
        except OSError:
            pass
        try:
            self.p.wait(60)
        except subprocess.TimeoutExpired:
            self.p.kill()
        self.note(f"exit {self.p.returncode} session {self.session_id}")
        time.sleep(0.3)


def red_png():
    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data))
    raw = b"".join(b"\x00" + b"\xff\x00\x00" * 64 for _ in range(64))
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 64, 64, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b"")
