# A harness's own files change only when the user's action names the write

A harness's settings, MCP, hook, skill and plugin files are the user's, and they steer that harness in the terminal as well, outside DM Bench. DM Bench writes to them only as the direct result of something the user did in DM Bench that names the write, and never by itself. We chose this because such a write changes how the harness behaves everywhere, and DM Bench cannot take it back from the machines it has been shared to.

## Considered Options

- **Installing what DM Bench needs into the harness's files by default**: rejected. Orca does this. It writes its status hooks into `~/.claude/settings.json` by default without a question (`references/orca/src/shared/settings/default-global-settings.ts:264`, `references/orca/src/main/claude/hook-service.ts:231-235`, read, not run), and by default it records a project as trusted in the harness's own configuration (`default-global-settings.ts:266`, `references/orca/src/main/claude/configuration/claude-folder-trust-file.ts:62`, read, not run).
- **Never writing to them at all**: rejected. T3 Code's docs say of the agents' MCP files that it "never changes those" (`references/t3code/docs/user/tools.md:17`, read, not run). DM Bench has two writes the user asks for: recording a Project Trust in the harness, and the vision's managing of a harness's settings from DM Bench.

## Consequences

- What DM Bench supplies for its own purposes goes to one Harness Conversation through the options that conversation starts with, so nothing stays behind in the user's setup. A feature another app builds by installing a hook or an MCP entry is built in DM Bench from what the harness reports and from those options.
- What a harness writes itself, as it would in the terminal, is not a write by DM Bench: its conversation files, its caches and its file history.
- Giving a Project Trust is such an action by the user, so a Harness Adapter may then record the folder as trusted in its harness.
