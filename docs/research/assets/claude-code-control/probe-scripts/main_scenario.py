"""One long headless session that exercises every event family."""
import base64
from drive import *

denied = {"touch": 0}


def permission(req):
    r.note(f"can_use_tool {req['tool_name']} {json.dumps(req['input'])[:200]}")
    tool = req["tool_name"]
    if tool == "Bash" and "forbidden" in req["input"].get("command", ""):
        return {"behavior": "deny", "message": "The user declined this command. Do not retry it."}
    if tool == "AskUserQuestion":
        answers = {q["question"]: q["options"][0]["label"] for q in req["input"]["questions"]}
        return {"behavior": "allow", "updatedInput": {**req["input"], "answers": answers}}
    if tool == "ExitPlanMode":
        return {"behavior": "deny", "message": "The user wants to keep planning. Stop here without editing."}
    return {"behavior": "allow"}


def turn(text, **extra):
    m = r.turn(text, **extra)
    return m


r = Run("headless-session", ["--model", "haiku", "--include-partial-messages", "--permission-prompt-tool", "stdio",
                             "--permission-mode", "default", "--thinking", "adaptive", "--thinking-display", "summarized",
                             "--forward-subagent-text", "--include-hook-events", "--replay-user-messages",
                             "--mcp-config", os.path.join(ROOT, "mcp.json")],
        permission=permission, env={"CLAUDE_CODE_ENABLE_TODO_TOOLS": "1"})
r.control({"subtype": "initialize", "hooks": None})
r.control({"subtype": "list_models"})
turn("Think carefully before answering: a bat and a ball cost 1.10 together, the bat costs 1.00 more than the ball. What does the ball cost? One sentence.")
r.control({"subtype": "mcp_status"})
turn([{"type": "image", "source": {"type": "base64", "media_type": "image/png", "data": base64.b64encode(red_png()).decode()}},
      {"type": "text", "text": "What colour is this image? One word."}])
turn("Use the Bash tool to run `ls`, then tell me the file names in one line.")
turn("Use the Read tool and then the Edit tool to change 'world' to 'there' in hello.txt. Reply with one line.")
turn("Run exactly this Bash command: `touch forbidden.txt`. If it is refused, say so in one line and stop.")
turn("First create a task list with TaskCreate containing three tasks: read hello.txt, count its lines, report. Then carry them out, marking each in_progress and completed with TaskUpdate. Keep the final reply to one line.")
turn("Use the Agent tool with subagent_type Explore and run_in_background false to find out how many lines hello.txt has. Reply with one line.")
turn("Use the AskUserQuestion tool to ask me whether I prefer tabs or spaces, then reply with my answer in one line.")
turn("Call the lucky_number tool from the mini MCP server and tell me the number in one line.")
turn("/greet DM Bench")
turn("/context")
turn("/usage")

# Interrupt in the middle of a turn.
r.note("turn: long count, then interrupt")
r.user("Count from 1 to 500, one number per line, no other text.")
seen = [0]
def enough(m):
    if m.get("type") == "stream_event" and m["event"].get("type") == "content_block_delta" and m["event"]["delta"].get("type") == "text_delta":
        seen[0] += 1
    return seen[0] >= 2 or m.get("type") == "result"
r.until(enough)
r.control({"subtype": "interrupt"}, wait=False)
r.result()
turn("What was the last number you wrote before you were stopped? One line.")

# Switch model and permission mode inside the same session.
r.control({"subtype": "set_model", "model": "sonnet"})
turn("Which model are you? One line.")
r.control({"subtype": "set_permission_mode", "mode": "acceptEdits"})
turn("Use the Edit tool to change 'there' back to 'world' in hello.txt. Reply with one line.")
r.control({"subtype": "set_model", "model": "haiku"})
r.control({"subtype": "set_permission_mode", "mode": "plan"})
turn("Make a very short plan for adding a third line to hello.txt, then call ExitPlanMode to present it.")
r.control({"subtype": "set_permission_mode", "mode": "default"})
r.control({"subtype": "get_context_usage", "detail": "summary"})
r.control({"subtype": "get_session_cost"})
r.control({"subtype": "get_usage", "skip_behaviors": True})
r.close()
