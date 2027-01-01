# DM Bench writes into a Harness's own files by itself in two cases only

A Harness's own files also steer that Harness in the terminal. DM Bench writes into them unprompted in only two cases, matching T3 Code and Orca: recording a Session's title in its Harness Conversation, and recording a Project's folder as trusted before starting a Harness there (unless switched off). Settings, MCP, hook, skill, and plugin files change only from a user action in DM Bench that names the write.

## Considered Options

- **No unprompted write, with a DM Bench prompt before the first start in a folder** (dropped ADR 0015): rejected. Neither app asks; T3 Code writes no trust at all, while Orca records trust by default with a global/per-Project opt-out.
- **Installing hooks or status lines by default** (Orca): rejected. We do not modify a Harness's settings, MCP, or hook files behind the user's back.
- **Omitting the title from the Harness**: rejected. Both apps write it so the name also appears in the Harness's own conversation list.

## Consequences

- Cloned repositories run their hooks and MCP servers in DM Bench without a prompt, unlike Claude Code in the terminal or desktop app.
- Features other apps build by installing hooks or MCP entries must instead use Harness reports and start options.
