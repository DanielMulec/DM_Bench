"""Python Agent SDK probe: sign-in, permission callback, model switch."""
import asyncio, dataclasses, json, sys
import claude_agent_sdk
from claude_agent_sdk import ClaudeAgentOptions, ClaudeSDKClient, PermissionResultAllow

out = open(sys.argv[1], "w")


def rec(direction, value):
    out.write(json.dumps({"dir": direction, "msg": value}, default=lambda o: dataclasses.asdict(o) if dataclasses.is_dataclass(o) else str(o)) + "\n")
    out.flush()


async def can_use_tool(name, tool_input, context):
    rec("note", {"can_use_tool": name, "input": tool_input})
    print("can_use_tool", name, tool_input)
    return PermissionResultAllow()


async def main():
    options = ClaudeAgentOptions(cwd="/private/tmp/dmbench-probes/claude-code-control/project", model="haiku",
                                 setting_sources=["project", "local"], strict_mcp_config=True,
                                 permission_mode="default", can_use_tool=can_use_tool)
    async with ClaudeSDKClient(options=options) as client:
        info = await client.get_server_info()
        print("sdk", claude_agent_sdk.__version__, "cli", info.get("claude_code_version"), "account keys", list(info.get("account", {})))
        for prompt in ["Run `touch py.txt` with Bash. Reply with one word.", "Which model are you? One line."]:
            if prompt.startswith("Which"):
                await client.set_model("sonnet")
            await client.query(prompt)
            async for message in client.receive_response():
                rec("out", {"class": type(message).__name__, **dataclasses.asdict(message)})
                if type(message).__name__ == "SystemMessage" and message.subtype == "init":
                    print("init apiKeySource", message.data.get("apiKeySource"), message.data.get("claude_code_version"))
                if type(message).__name__ == "ResultMessage":
                    print("result", message.subtype, repr(message.result))


asyncio.run(main())
