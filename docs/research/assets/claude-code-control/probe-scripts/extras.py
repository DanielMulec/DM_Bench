"""Short probes: bare mode sign-in, prompts without --permission-prompt-tool,
terminal-only slash commands, and control requests for feature reach."""
from drive import *


def asked(req):
    r.note(f"can_use_tool {req['tool_name']}")
    return {"behavior": "allow"}


# 1. --bare never reads the claude.ai login.
r = Run("headless-bare", ["--bare", "--model", "haiku"])
r.control({"subtype": "initialize", "hooks": None})
r.turn("Reply with exactly: ok")
r.close()

# 2. No --permission-prompt-tool: who answers a permission prompt?
r = Run("headless-no-prompt-tool", ["--model", "haiku", "--permission-mode", "default"], permission=asked)
r.control({"subtype": "initialize", "hooks": None})
r.turn("Run `touch noflag.txt` with Bash. If refused, say so in one line and stop.")
r.close()

# 3. Feature reach.
r = Run("headless-features", ["--model", "haiku", "--permission-prompt-tool", "stdio", "--permission-mode", "default", "--replay-user-messages"],
        permission=asked, env={"CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING": "true"})
r.control({"subtype": "initialize", "hooks": None})
for command in ["/status", "/permissions", "/hooks", "/memory", "/resume", "/rewind", "/login", "/model", "/effort status"]:
    r.turn(command)
first = str(uuid.uuid4())
r.turn("Use Read then Write to replace the contents of hello.txt with the single line 'rewritten'. Reply 'done'.", uuid=first)
r.control({"subtype": "rewind_files", "user_message_id": first, "dry_run": True})
r.control({"subtype": "rewind_files", "user_message_id": first})
r.note("hello.txt after rewind: " + repr(open(os.path.join(PROJECT, "hello.txt")).read()))
for request in [{"subtype": "get_binary_version"}, {"subtype": "get_hooks_listing"}, {"subtype": "list_permission_rules"},
                {"subtype": "reload_skills"}, {"subtype": "file_suggestions", "query": "hel"}]:
    r.control(request)
r.close()
