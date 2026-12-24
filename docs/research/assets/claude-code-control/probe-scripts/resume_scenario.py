"""Resume an earlier headless session in a new process, then: remembered permission,
a message sent mid-turn, a background subagent, and ultracode with a workflow."""
import sys
from drive import *

old = sys.argv[1]


def permission(req):
    r.note(f"can_use_tool {req['tool_name']} {json.dumps(req['input'])[:200]}")
    if req["tool_name"] == "Bash" and req["input"].get("command", "").startswith("touch"):
        return {"behavior": "allow", "updatedPermissions": [{"type": "addRules", "rules": [{"toolName": "Bash", "ruleContent": "touch *"}], "behavior": "allow", "destination": "session"}]}
    return {"behavior": "allow"}


def results_until_idle(quiet=25):
    """Read results until no background task is running and nothing arrives."""
    while True:
        m = r.until(lambda m: m.get("type") == "result" or (m.get("type") == "system" and m.get("subtype") == "background_tasks_changed" and not m.get("tasks")), quiet)
        if m is None:
            return
        if m.get("type") == "result":
            r.note(f"extra result origin={json.dumps(m.get('origin'))} :: {str(m.get('result'))[:160]!r}")


r = Run("headless-resume", ["--resume", old, "--model", "haiku", "--include-partial-messages", "--permission-prompt-tool", "stdio",
                            "--permission-mode", "default", "--forward-subagent-text", "--replay-user-messages"], permission=permission)
r.control({"subtype": "initialize", "hooks": None})
r.turn("What did you change in hello.txt earlier in this conversation? One line.")
r.turn("Run `touch first.txt` with Bash. Reply with one word.")
r.turn("Now run `touch second.txt` with Bash. Reply with one word.")

r.note("turn: message sent while a tool is running")
r.user("Run `sleep 6` with Bash in the foreground, then reply 'done'.")
r.until(lambda m: m.get("type") == "assistant" and any(b["type"] == "tool_use" for b in m["message"]["content"]))
time.sleep(1)
r.user("Additional instruction: end your reply with the word BANANA.")
r.result()
results_until_idle(12)

r.turn("Use the Agent tool with subagent_type Explore and run_in_background true to count the lines in hello.txt. Do not wait; reply 'started' immediately.")
results_until_idle(25)

r.control({"subtype": "apply_flag_settings", "settings": {"ultracode": True, "effortLevel": "low"}})
r.control({"subtype": "get_settings"})
r.turn("Run a workflow with exactly two agents, each of which only replies with the single word OK. Do nothing else. Afterwards report their replies in one line.")
results_until_idle(40)
r.close()
