#!/bin/bash
# One read-only babysit check for the agent that launched subagents in this repo.
# Prints: every running subagent run started from this checkout (state, seconds since its last
# update, commits and uncommitted files of a child's worktree), permission asks still waiting on
# Daniel, and the machine's load and heat.
# Usage: scripts/babysit.sh
set -u
repo=$(cd "$(dirname "$0")/.." && pwd)
runs="${TMPDIR:-/tmp}"; runs="${runs%/}/pi-subagents-uid-$(id -u)/async-subagent-runs"
log="$HOME/.pi/agent/extensions/pi-permission-system/logs/pi-permission-system-permission-review.jsonl"

echo "check at $(date '+%H:%M:%S')"
python3 - "$repo" "$runs" "$log" <<'PY'
import glob, json, os, subprocess, sys, time
repo, runs, log = sys.argv[1:4]

def git(cwd, *args):
    try:
        return subprocess.run(["git", "-C", cwd, *args], capture_output=True, text=True, timeout=10).stdout.strip()
    except Exception:
        return ""

found = False
for path in sorted(glob.glob(os.path.join(runs, "*", "status.json")), key=os.path.getmtime):
    try:
        status = json.load(open(path))
    except Exception:
        continue
    if status.get("state") != "running" or not str(status.get("cwd", "")).startswith(repo):
        continue
    found = True
    idle = int(time.time() - status.get("lastUpdate", 0) / 1000)
    print(f"run {status.get('runId', '')[:8]}: running | last update {idle}s ago")
    for step in status.get("steps", []):
        line = f"  {step.get('agent')} \"{step.get('label') or ''}\": {step.get('status')}"
        cwd = step.get("cwd") or ""
        if step.get("status") == "running" and cwd and cwd != repo and os.path.isdir(cwd):
            ahead = git(cwd, "rev-list", "--count", "origin/main..HEAD") or "?"
            last = git(cwd, "log", "-1", "--format=%h %cr %s")
            dirty = len([l for l in git(cwd, "status", "--porcelain").splitlines() if l])
            line += f" | worktree: {ahead} commits beyond main, last: {last or 'none'}, uncommitted files: {dirty}"
        print(line)
if not found:
    print("no subagent run from this checkout is running")

waiting = {}
try:
    lines = open(log).read().splitlines()[-400:]
except OSError:
    lines = []
for raw in lines:
    try:
        row = json.loads(raw)
    except ValueError:
        continue
    request, event = row.get("requestId"), row.get("event", "")
    if not request:
        continue
    if event == "permission_request.waiting":
        if request not in waiting:
            waiting[request] = row
        elif row.get("command"):
            waiting[request] = row
    elif event.startswith("permission_request.") or event == "forwarded_permission.response_received":
        waiting.pop(request, None)
if waiting:
    for row in waiting.values():
        command = (row.get("command") or row.get("path") or "").replace("\n", " ")[:120]
        print(f"WAITING ON DANIEL since {row.get('timestamp', '')[11:19]} UTC: {row.get('agentName') or 'this session'} | {row.get('matchedPattern')} | {command}")
else:
    print("permission asks waiting: none")
PY
heat=$(pmset -g therm 2>/dev/null | grep -v -i 'has been recorded' | grep -v '^[[:space:]]*$' | tr '\n' ';')
echo "machine: load $(sysctl -n vm.loadavg | tr -d '{}') of $(sysctl -n hw.ncpu) cores | heat: ${heat:-no thermal or performance warning}"
