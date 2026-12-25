# DM Bench writes into a harness's own files by itself in two cases only

A harness's own files steer that harness in the terminal as well, outside DM Bench. DM Bench writes into them by itself in two cases: a Session's title goes into the Harness Conversation, and a Project's folder is recorded as trusted in the harness before a Harness starts there, unless the user has switched that off. A harness's settings, MCP, hook, skill and plugin files change only as the direct result of something the user did in DM Bench that names the write. We chose this because DM Bench does what T3 Code and Orca do: both write their title into Claude Code's conversation, Orca records the trust by default, and T3 Code writes nothing into Claude Code's settings, hook and MCP files.

## Considered Options

- **No write at all without an action of the user that names it, with a question of DM Bench's own before the first Harness starts in a folder**: we decided this first, as ADR 0015, and dropped it on 25 December 2026. Neither app asks such a question. T3 Code asks nothing and writes no trust, so Claude Code does not use the folder's own allow rules there. Orca records the trust before Claude Code starts, after checking a switch the user can turn off for everything or for one project (`references/orca/src/main/claude/structured/launch/claude-structured-workspace-trust.ts:23-83`, read, not run). Daniel chose Orca's way.
- **Installing what DM Bench needs into the harness's files by default**: rejected. Orca does this: by default it writes its status hooks and a status line into `~/.claude/settings.json` without a question (`references/orca/src/shared/settings/default-global-settings.ts:264`, `references/orca/src/main/claude/hook-service.ts:229-235`, read, not run). T3 Code's docs say of the agents' MCP files that it "never changes those files" (`references/t3code/docs/user/tools.md:17-18`, read, not run), and a scout found no write by T3 Code into Claude Code's settings or hook files (not opened by us).
- **Leaving the title out of the harness**: rejected. Both apps write the name they chose into Claude Code's saved conversation, so it also shows where the harness lists its conversations (`references/t3code/apps/server/src/orchestration-v2/Orchestrator.ts:6975-6990`, `references/orca/src/main/claude/conversation-naming/claude-conversation-naming.ts:295-304`, read, not run).

## Consequences

- A repository cloned from someone else runs its hooks and MCP servers in DM Bench without a question, where Claude Code's terminal and Claude Code for Desktop ask first. Daniel was told this before he chose.
- A feature another app builds by installing a hook or an MCP entry has to be built in DM Bench another way, such as from what the harness reports and from the options a Harness Conversation starts with.
- What a harness writes itself, as it would in the terminal, is not a write by DM Bench: its conversation files, its caches and its file history.
