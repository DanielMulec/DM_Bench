# The files the drivers hand to the harnesses (the bundle)

## mcp.json
{ "mcpServers": { "dmbench": { "command": "node", "args": ["/tmp/dmbench-probes/harness-extension-points/bin/probe-mcp.mjs", "/tmp/dmbench-probes/harness-extension-points/out/claude-mcp-cli.jsonl"], "env": { "PROBE_TAG": "claude-cli" } } } }


## claude-settings.json
{ "hooks": { "SessionStart": [ { "hooks": [ { "type": "command", "command": "/tmp/dmbench-probes/harness-extension-points/bin/record-hook.sh claude-settings" } ] } ], "PreToolUse": [ { "matcher": "mcp__dmbench__.*", "hooks": [ { "type": "command", "command": "/tmp/dmbench-probes/harness-extension-points/bin/record-hook.sh claude-pretool" } ] } ] } }


## bundle/.claude-plugin/plugin.json
{ "name": "dmbench-bundle", "version": "0.0.1" }


## bundle/skills/dmbench-shared-skill/SKILL.md
---
name: dmbench-shared-skill
description: Use when the user asks for the DM Bench probe word.
---

The probe word is HELIOTROPE.


## bundle/AGENTS.md
# Bundle instructions
The bundle instruction codeword is VERMILION.


## bundle/.agents/mcp_config.json
{ "mcpServers": { "dmbenchdir": { "command": "node", "args": ["/tmp/dmbench-probes/harness-extension-points/bin/probe-mcp.mjs", "/tmp/dmbench-probes/harness-extension-points/out/agy-mcp-adddir.jsonl"], "env": { "PROBE_TAG": "agy-adddir" } } } }


## bundle/.agents/hooks.json
{ "probe": { "PreInvocation": [ { "type": "command", "command": "/tmp/dmbench-probes/harness-extension-points/bin/record-hook.sh agy-adddir" } ] } }

## bundle/.agents/skills -> ../skills (symbolic link)
