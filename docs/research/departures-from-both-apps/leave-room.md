# Departures from T3 Code and Orca: how the rest of the vision is meant to fit the architecture

Area: ticket "Does the architecture leave room for the rest of the vision" (issue 13), points 1 to 26. No ADR was added by this ticket. Apps read in code, not run: T3 Code at commit fa1b6d7f, Orca at bcf5e20a. "T3:" paths are relative to `references/t3code`, "Orca:" paths to `references/orca`.

## 1. Count

(filled at the end)

## 2. The departures

(entries are written under "Working entries" below and moved here, ordered, at the end)

## 3. Follows both apps

(filled at the end)

## 4. No decision to compare

(filled at the end)

## 5. Corrections

(collected as found)

## 6. Not read, not found, unsure

(collected as found)

## Progress

- 1a done (T3 Code only) — tools handed to a running Harness as MCP servers at conversation start; a Turn can start without a user message
- 1b done (neither, solved differently) — answer of a Session started by another arrives as a new Turn, never a blocking call
- 1c done (no decision to compare) — MCP server or command line decided with the feature
- 2a open — Session Item kinds are an open list with a plain fallback
- 2b open — a Module adds Session Items through the Core; a Slot for who draws a kind later
- 2c open — generative UI as HTML or data designed later
- 3a open — Harness Contract declared as data that could cross processes
- 3b open — vertical slice 1 calls the Claude Code adapter inside the Host
- 3c open — later route for an added Harness: ACP by configuration
- 4a open — usage stored per Turn as the Harness reports it, per Model, unsummed
- 4b open — the Session Record is the only source of usage figures
- 4c open — usage from the terminal decided with telemetry
- 5a open — access check covers every channel on the Host's port; picture channel beside the connection
- 5b open — how to get a picture of a browser DM Bench did not start
- 6a open — a Session stores its Working Folder
- 6b open — a Harness Conversation never changes folder
- 6c open — a Git worktree per Session added to the vision for a later slice
- 7a open — phone code editor: Monaco or CodeMirror in a web view, probed later
- 7b open — fallback: a simpler editor on the phone
- 8a open — access can be given to a bot or Plugin and is checked on every request
- 8b open — both doors (MCP server, command line) fit, reaching the same Host functions
- 8c open — whether a command line alone is enough, carried to issue 14
- 9 open — mail bridge as a Plugin that sends in as an outside sender
- 10a open — Plugin interface options: sandboxed frame in a Slot
- 10b open — Plugin interface options: web view in the Phone App
- 11 open — the Host holds which Plugins are on, so policy can sit there
- 12a open — every request is checked (organisations and roles)
- 12b open — every message records its sender
- 13a open — Kanban board built as a Module
- 13b open — the Module's Host half does the GitHub/GitLab sync
- 14 open — today view as a Module with a view
- 15a open — MCP servers added once, supplied at conversation start, translated in each adapter
- 15b open — skills added once, same route
- 15c open — hooks added once, same route
- 16 open — one permission setting mapped inside each adapter
- 17a open — files and Git go through the connection
- 17b open — the editor is a shared library
- 18 open — importing older sessions
- 19 open — installer with Electron's usual tools
- 20 open — without Tailscale the Host's own Pairing holds on any route
- 21 open — Harness settings files read and written by the adapter through a Capability
- 22 open — Plugin store is only finding and fetching; install into a running DM Bench
- 23a open — slice 1: check that usage is stored per Model
- 23b open — slice 1: Harness Contract declared with Effect Schema
- 23c open — slice 1: test that HTTP without access is refused
- 23d open — slice 1: import rule, Host never imports Electron
- 23e open — slice 1: adapter is handed a folder, never a Project
- 24a open — no fake Harness Adapter
- 24b open — Harness tests run the real Claude Code on the subscription, on the Mac only
- 25 open — what keeps the vision safe
- 26 open — Phone App in React Native, Daniel keeps it

## Working entries

### [1a] "Does the architecture leave room", point 1: DM Bench hands its own tools to a running Harness, through the list of MCP servers supplied when a Harness Conversation starts

An MCP server is a small program that offers tools to an agent in a standard way.

- **DM Bench:** Sessions talking to each other, a Harness using another as a subagent and a Harness controlling the Kanban board all go through DM Bench's own tools. The room for this is that the Harness Contract takes a list of MCP servers per Session at start, and a Turn can start without a user message.
- **T3 Code:** that route. It puts its own MCP server into every session. T3 `docs/internals/03_providers.md:75` (design note): "**T3 MCP tools.** Inject the thread's authenticated MCP server so agents can reach T3 tools, and". T3 `apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:3247-3249` (code, Claude): "mcpServers: {" ... "[CLAUDE_T3_MCP_SERVER]: {".
- **Orca:** hands its own functions to agents as its `orca` command line plus skills (instruction folders), not as MCP tools. It puts the session's identity into the agent's environment. Orca `src/main/runtime/agent-session/environment/structured-session-child-env.ts:106` (code): "[ORCA_AGENT_SESSION_ID_ENV]: sessionId,". Orca does supply a list of MCP servers to a new chat, but it is the user's list and a bot's own: `src/main/mcp-servers/session-mcp-launch.ts:1` "// Which MCP servers a new chat session gets from Orca, decided on the host that runs it: a bot's own". A search of `src` (tests excluded) for `new McpServer`, `McpServer(` and `tools/list` showed only client, bridge and relay code, no server of Orca's own functions (inferred from the hits).
- **Class:** T3 Code only. Orca gives its agents the same powers through a command line.
- **What forced it:** an earlier decision: point 13 of "The contract between DM Bench and a harness" ("Starting also takes a list of MCP servers DM Bench supplies for that Session").
- **Following the apps would be:** both let a running agent call the app's own functions and both start turns the user did not type; they differ on the door, MCP tools (T3 Code) or a command line (Orca) (inferred).

### [1b] Point 1: the answer of a Session that another Session started arrives as a new Turn, never as a tool call that blocks

A tool call that blocks means the asking agent sits and waits inside one call until the answer is there.

- **DM Bench:** the answer of a child Session always comes back as a new Turn of the parent.
- **T3 Code:** a new turn is the default, and a blocking wait is also offered. T3 `packages/contracts/src/orchestratorMcp.ts:213` (code): "Default 'async'. 'wait' only if this turn needs the result. A question or approval ends the wait." The wait is at most 45 seconds (`:217` "At most 45 s. A timeout does not cancel the child."). In wait mode the answer comes through the blocking call: `apps/server/src/mcp/OrchestratorMcpService.ts:3596-3598` "// Async delegations wake the parent on every child terminal; wait" ... `completionWake: input.mode === "wait" ? "settled_only" : "always",`.
- **Orca:** the same shape, a wake by default and an optional blocking wait. Orca `docs/site/content/docs/cli/orchestration.mdx:64` (design note): "After starting workers, end your turn. Orca wakes the coordinator when a worker reports, asks, or stops." In code the message to a chat is queued as a turn: `src/main/runtime/orchestration/mailbox/structured-pointer/structured-mailbox-pointer-host.ts:284` "delivery: 'queue',". But `check` has `--wait`: `src/cli/specs/orchestration.ts:68` "--wait: block until a matching message arrives or --timeout-ms expires." and `ask --wait` blocks up to 30 minutes (`:247`). An agent running in Orca's terminal gets only a notice to run `check` and fetches the answer itself (`src/main/runtime/orchestration/mailbox/formatting/message-formatting.ts:235`).
- **Class:** neither, solved differently. Both default to what DM Bench decided, and both also let the agent wait inside a call, which DM Bench's "never" rules out. If "never" was meant as "not by default", this would be `both`.
- **What forced it:** nothing recorded. The resolution says only "Agreed here on top of that".
- **Following the apps would be:** a child's answer wakes the parent as a new turn, and an agent may also choose a time-limited blocking wait (inferred).

### [1c] Point 1: whether Harnesses get an MCP server or a command line is decided with the feature

- **Class:** no decision to compare. It hands the choice to a later design.

