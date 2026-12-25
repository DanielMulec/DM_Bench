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
- 2a done (neither, solved differently) — Session Item kinds are an open list with a plain fallback
- 2b done (neither, solved differently) — a Module adds Session Items through the Core; a Slot for who draws a kind later
- 2c done (no decision to compare) — generative UI as HTML or data designed later
- 3a done (neither, solved differently) — Harness Contract declared as data that could cross processes
- 3b done (both) — vertical slice 1 calls the Claude Code adapter inside the Host
- 3c done (T3 Code only) — later route for an added Harness: ACP by configuration
- 4a done (neither, solved differently) — usage stored per Turn as the Harness reports it, per Model, unsummed
- 4b done (neither, solved differently) — the Session Record is the only source of usage figures
- 4c done (no decision to compare) — usage from the terminal decided with telemetry
- 5a done (both) — access check covers every channel on the Host's port; picture channel beside the connection
- 5b done (no decision to compare) — how to get a picture of a browser DM Bench did not start
- 6a done (both) — a Session stores its Working Folder
- 6b done (Orca only) — a Harness Conversation never changes folder
- 6c done (both) — a Git worktree per Session added to the vision for a later slice
- 7a done (neither, solved differently) — phone code editor: Monaco or CodeMirror in a web view, probed later
- 7b done (Orca only) — fallback: a simpler editor on the phone
- 8a done (mix) — access can be given to a bot or Plugin and is checked on every request
- 8b done (both) — both doors (MCP server, command line) fit, reaching the same Host functions
- 8c done (no decision to compare) — whether a command line alone is enough, carried to issue 14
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

### [2a] Point 2: the list of Session Item kinds is open, and a kind the Client does not know shows in a plain fallback form

- **DM Bench:** new kinds can be added, and a phone or window that does not know one still shows it plainly (first fixed as point 23 of "What a module is").
- **T3 Code:** an unknown item kind is dropped from the list, not shown. T3 `packages/contracts/src/baseSchemas.ts:285-286` (code): "decode: (values) =>" / "values.filter((value) => !isUnknownUnionMember(value)) as ReadonlyArray<". It is applied to turn items at `packages/contracts/src/orchestrationV2.ts:2522` "knownRowsFirst(union, ForwardCompatibleUnionArray(union.members, \"type\"))".
- **Orca:** an unknown kind is kept in storage and shown to nobody. Orca `src/shared/agent-session/journal/agent-session-journal-schemas.ts:247` (code): "/** Every body kind this build knows; a body of another kind is kept as-is and drawn by nobody. */". The screen projection: `src/shared/agent-session/view/structured-agent-session-item-blocks.ts:117` "// Turn records are timing only; unknown newer-host kinds must not become text."
- **Class:** neither, solved differently. Both expect unknown kinds from a newer host; T3 Code drops them, Orca keeps and hides them.
- **What forced it:** an earlier decision: point 23 of "What a module is and what keeps modules apart".
- **Following the apps would be:** an old Client ignores a kind it does not know and shows nothing for it (inferred).

### [2b] Point 2: generative UI and a board inside a Session come from a Module that adds Session Items through the Core, with a Slot for who draws a kind added when first needed

Generative UI means screens the agent makes up while it works. A Module is a part of DM Bench with its own code that other parts cannot touch; a Slot is a named place a Module fills.

- **DM Bench:** a separate part can add its own kind of item to a Session through the shared Core, and later claim the drawing of it.
- **T3 Code:** no module adds item kinds. All kinds are listed in one central schema (`packages/contracts/src/orchestrationV2.ts:2240` "function turnItemSchema...") and the web app branches on them centrally (`apps/web/src/session-logic.ts:359` "case \"dynamic_tool\":"). Its agent-made pages arrive through a tool call (`html_render`, or an MCP App from an outside server) and are drawn in a sandboxed frame: `apps/web/src/components/files/BrowserDocumentFrame.tsx:547-548` (code): "// Never allow-same-origin: the opaque origin keeps the page out of the app's session." / "sandbox=\"allow-scripts allow-forms\"". No board or other app view inside a chat was found (lead: earlier scout report; not searched again beyond the item kinds).
- **Orca:** the same structure: one central list of kinds. Its bots feature does keep its own kinds in a separate file that the central list pulls in: `src/shared/agent-session/journal/agent-session-journal-schemas.ts:244` "...BOT_JOURNAL_ITEM_BODIES". That is a compile-time list, not something a part adds through a public door. Its agent-made pages come from a marker line in the reply text (`src/shared/native-chat/visuals/native-chat-visual-directive.ts:1` "::orca-visual{file=\"chart.html\" title=\"Usage\"}") drawn with `sandbox="allow-scripts"` (`src/renderer/src/components/native-chat/media/visuals/NativeChatVisualFrame.tsx:209-210`). No board inside a chat found.
- **Class:** neither, solved differently for the route. The board inside a Session is something neither app has (neither, not in the apps).
- **What forced it:** an earlier decision: ADR 0010 / "What a module is" point 5 ("While DM Bench runs, a Module reaches another only through the Core"). The wish itself is `VISION.md:47`: "such a separate view also should be able to be launched inside the chat stream as well".
- **Following the apps would be:** new item kinds and their drawing are added by editing one central list, and agent-made pages appear as sandboxed frames inside the chat (inferred).

### [2c] Point 2: whether generative UI is HTML in a sandboxed frame or data drawn by DM Bench's own components is designed later

- **Class:** no decision to compare. It defers the choice.

### [3a] Point 3: the Harness Contract is declared as data, with nothing in it that could not cross to another process

A process is a running program. "Could cross" means the contract could later be spoken between two programs, which a Plugin that brings a Harness would need.

- **DM Bench:** the contract's operations and Session Items are message shapes and streams only, so a Harness Adapter could one day run outside the Host.
- **T3 Code:** the items are declared as data, the adapter's interface is not. It is a code interface for use inside the server: T3 `packages/provider-core/src/server/ProviderAdapter.ts:903` "readonly events: Stream.Stream<ProviderAdapterEvent, ProviderAdapterError>;" sits beside functions handed back and forth in memory, `:905` "readonly onTurnItemDelivered?: (item: OrchestrationV2TurnItem) => void;" and a filter function passed into `:907` "readonly subscribeEvents?: (". The item shapes come from the shared schema package (`ProviderAdapter.ts` imports `@t3tools/contracts/orchestrationV2`).
- **Orca:** the same split. Item shapes are declared with a schema library (Zod, `src/shared/agent-session/journal/agent-session-journal-schemas.ts:150`), the adapter is a TypeScript type with in-memory callbacks: `src/main/native-chat/agent-session-wire/providers/structured-agent-session-adapter.ts:154-155` "/** Persist process identity before handshake..." / "onSpawned?: (process: AgentSessionProcessIdentity) => Promise<void>".
- **Class:** neither, solved differently.
- **What forced it:** an earlier decision: ADR 0011 (Plugin code never runs inside the Host process), with "A Plugin that brings a Harness is left room for" (point 12 of "What a module is").
- **Following the apps would be:** declare what a Harness reports as data, and let the adapter interface be ordinary code that only works inside the Host (inferred).

### [3b] Point 3: vertical slice 1 still calls the Claude Code Harness Adapter inside the Host

- **Class:** both.
- **T3 Code:** the Claude adapter is server code that imports Anthropic's SDK: `apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:96` "} from \"@anthropic-ai/claude-agent-sdk\";".
- **Orca:** the Claude adapter is main-process code that loads the SDK in place: `src/main/claude/claude-agent-sdk-loader.ts:5` "() => import('@anthropic-ai/claude-agent-sdk')".

### [3c] Point 3: the cheapest later route for an added Harness is an ACP Harness added by configuration, through the separate ACP part

ACP is an open protocol many coding agents speak.

- **DM Bench:** a user would later add an ACP agent by entering settings, not by installing code.
- **T3 Code:** does this now. T3 `docs/user/providers-acp.md:3` (user doc): "T3 Code can run any coding agent from the official [ACP Registry](https://agentclientprotocol.com/get-started/registry) or any local ACP-compatible command."
- **Orca:** has a shared ACP part (`src/main/acp/`), but the set of agents is built in; I found no way to enter an ACP command of your own (searched `src` and `docs/site/content` for custom agent, custom ACP and "add an agent"). Its registry lookup (`src/main/acp/registry/acp-registry-catalog.ts:10`) serves agents Orca itself manages. Its plan for added harnesses is data in a plugin, not built: `docs/reference/plugin-manifest.md:283` (design note) "`agentHarnesses`: New coding-agent harnesses described as data: how to launch them and read their status."
- **Class:** T3 Code only.
- **What forced it:** an earlier decision: ADR 0003 (the ACP part is kept separate).
- **Following the apps would be:** the apps differ; both keep the ACP handling as its own part and both treat an added harness as something described by configuration or data, Orca only as a plan (inferred).

### [4a] Point 4: each Turn's usage is stored as the Harness reports it, per Model and unsummed

Usage means how many tokens (the units a model is billed and limited in) were spent.

- **DM Bench:** a Turn keeps one set of figures for each Model that worked in it, never added together.
- **T3 Code:** keeps figures per turn, added together. A turn holds the main agent's totals, a list of model names and one lump for everything else: T3 `packages/contracts/src/providerRuntime.ts:58` `usageScope: Schema.Literal("main_agent"),`, `:65` "models: Schema.optional(Schema.Array(TrimmedNonEmptyStringSchema))," and `:69` "// Provider-ledger counts beyond the main agent, such as native subagents and compaction.". For Claude it receives figures per model and adds them up: `apps/server/src/provider/ClaudeTurnTokenUsage.ts:125-126` "inputTokens += after.input - (before?.input ?? 0);" / "outputTokens += after.output - (before?.output ?? 0);".
- **Orca:** the chat record keeps how full the context window (the model's working memory) is, not spending per Model per turn: `src/shared/agent-session/conversation-context/agent-session-context-usage.ts:1` "// Context facts replace their namesake on the open/newest turn; readers use the newest row carrying each part." Its statistics are worked out later from the harness's own files, where a session row has one model: `src/main/claude-usage/types.ts:29` "model: string | null" (daily totals are split by model, `:43-46`).
- **Class:** neither, solved differently.
- **What forced it:** a sentence of `VISION.md:99`: "Tokens per LLM" (with line 100, "Tokens per chat session"). The resolution adds: "figures that are not recorded can never be shown for old Sessions."
- **Following the apps would be:** not keeping per-Model figures for each Turn in the Session Record; per-model totals would come from the harness's own history files (inferred).

### [4b] Point 4: the Session Record is the only source of usage figures

- **DM Bench:** usage screens are built from what DM Bench recorded itself, not from the harnesses' own files.
- **T3 Code:** builds its Usage screen from each harness's own history. T3 `docs/user/usage.md:13` (user doc): "**Usage access**: T3 Code reads an agent's local history only for agents you have turned on and allowed." In code the readers are the drivers of kind "scan": `apps/server/src/usage/UsageService.ts:120-121` "const scanReaders = BUILT_IN_USAGE_DRIVERS.flatMap((driver) =>" / `driver.usage?.kind === "scan" ? [{ driver, reader: driver.usage }] : [],`.
- **Orca:** the same kind of source. Orca `src/main/runtime/rpc/methods/host-management/usage-analytics.ts:5` (code): "// The host that holds the agent transcripts computes their usage; clients only read it."
- **Class:** neither, solved differently. Both read the harnesses' transcripts (their saved conversation files), so they also count use from a terminal.
- **What forced it:** an earlier decision: ADR 0004 (DM Bench owns the Session Record and everything it shows comes from it).
- **Following the apps would be:** usage figures come from reading the harnesses' own history files on the Host, with the user's permission in T3 Code's case (inferred).

### [4c] Point 4: usage from the terminal, outside DM Bench, is decided with telemetry

- **Class:** no decision to compare. It defers the question.

### [5a] Point 5: the access check covers every channel on the Host's port, so a channel for a live picture can be added beside the connection

- **Class:** both (both check access on the channel that carries their built-in browser's picture; T3 Code uses a second channel, Orca the same one).
- **T3 Code:** `apps/server/src/preview/ServerBrowserStream.ts:102` "const session = yield* authenticateMediaRequest(AuthOrchestrationReadScope);" on its own route `:31` `const PREVIEW_STREAM_ROUTE_PREFIX = "/api/preview-stream";`.
- **Orca:** every request on the WebSocket is checked, `src/main/runtime/rpc/server/runtime-rpc-websocket-dispatch.ts:152-156` "const device = authenticatedSocket" ... ": this.deviceRegistry?.validateToken(token ?? '')", and the picture is one of those methods (`src/main/runtime/rpc/server/runtime-rpc-mobile-method-routing.ts:107` "'browser.screencast',").

### [5b] Point 5: how DM Bench gets the picture of a browser it did not start is left open

- **Class:** no decision to compare. It is an open question carried to "Order of the vertical slices after the first".

### [6a] Point 6: a Session stores its Working Folder, which is always the Project's folder for now

- **Class:** both.
- **T3 Code:** a thread stores it, empty meaning the project's own folder: `packages/contracts/src/orchestrationV2.ts:623` "worktreePath: Schema.NullOr(NonBlankString),".
- **Orca:** a session record stores its location: `src/shared/agent-session/lifecycle/agent-session-record.ts:131` "location: AgentSessionExecutionLocation".

### [6b] Point 6: a Harness Conversation never changes folder

- **DM Bench:** once a harness's own conversation has started in a folder, DM Bench does not move it to another.
- **T3 Code:** does move conversations to other folders. The agent can move its thread into a new worktree (a second checkout of the same repository): `apps/server/src/mcp/toolkits/worktree/tools.ts:31-33` `const WorktreeHandoffTool = Tool.make("t3_worktree_handoff", {` ... "Move THIS thread to a new git worktree and branch. ... The next turn resumes the task there automatically." The user can also move it to another project: `docs/user/thread-sidebar.md:33` (user doc): "The thread keeps its conversation and link. The next message runs in the destination project folder." For Pi it copies the harness's conversation file into the new folder (`packages/provider-pi/src/server/adapter.ts:3297` "// CLI --fork uses Pi's own session format and sets the destination cwd."). That Claude Code really reopens the same conversation in the new folder was not traced end to end and not run.
- **Orca:** keeps a chat in its place. `src/shared/agent-session/lifecycle/agent-session-record.ts:20` (code): "/** Identity pins location, provider and account home independently of terminal tabs; ...". One exception in its history screen: `docs/site/content/docs/agents/session-history.mdx:52` (user doc): "Claude must resume in its original workspace; Codex can resume in another workspace".
- **Class:** Orca only. T3 Code lets a thread change folder. Orca holds it for chats and lets an old Codex conversation be picked up elsewhere.
- **What forced it:** nothing recorded. The resolution states it as part of what is kept open: "a Harness Conversation never changes folder."
- **Following the apps would be:** the apps differ; what they share is that the folder is stored per conversation and Claude's conversation is tied to the folder it was filed under (inferred).

### [6c] Point 6: a Git worktree for each Session was added to the vision, for a later vertical slice

A worktree is a second checkout of the same repository in its own folder, so two agents do not edit the same files.

- **Class:** both.
- **T3 Code:** `docs/user/thread-sidebar.md:3` "Choose **New worktree** when a task needs its own Git branch and working directory".
- **Orca:** `docs/site/content/docs/model/worktrees.mdx:8` "every task gets its own on-disk copy of the repo via `git worktree`." (Orca gives one to every task by default.)

### [7a] Point 7: the code editor on the phone is meant to be Monaco or CodeMirror 6 in a web view, chosen after a probe of both on the Pixel 6

Monaco (the editor inside VS Code) and CodeMirror are ready-made code editors written for web pages. A web view is a web page shown inside a phone app.

- **DM Bench:** the plan is a real code editor on the phone; which one is chosen when it is built, after trying both.
- **T3 Code:** its phone app has no code editor; files are for reading. No `package.json` in the clone's root or `apps/` names Monaco or CodeMirror (searched), and the one place the React Native phone app writes a project file that I found saves a proposed plan: `apps/mobile/src/features/threads/ProposedPlanCard.tsx:30` "const writeFile = useAtomCommand(projectEnvironment.writeFile, { reportFailure: false });". (Its trial second phone app has the same kind of use in `apps/mobile-nitro/src/features/thread/Timeline.tsx:1849`.)
- **Orca:** its phone uses a web view for its session and files screens, but edits code in a plain text field: `mobile/src/files/preview/MobileFilePreviewEditableSource.tsx:49` "<TextInput". Neither `mobile/package.json` nor the web page names Monaco or CodeMirror for the phone; Monaco is desktop only (`package.json:358` `"monaco-editor": "^0.55.1",`, root package; `mobile/package.json` has no match).
- **Class:** neither, solved differently. Neither phone app has a full code editor.
- **What forced it:** a sentence of `VISION.md:35`: "have, on the one hand, a code editor available that is equal to the power of the one in VS Code, made it be from Monaco or because of ThinkingMobile, made it be CodeMirror6."
- **Following the apps would be:** no full code editor on the phone: at most a plain text field (inferred).

### [7b] Point 7: the fallback is a simpler editor on the phone, as Orca has

- **DM Bench:** if neither library works on the phone, the phone gets a plain editor.
- **T3 Code:** has no code editor on the phone at all (see 7a).
- **Orca:** does exactly this: `mobile/src/files/preview/MobileFilePreviewEditableSource.tsx:49` "<TextInput" for code files.
- **Class:** Orca only. T3 Code offers reading only.
- **What forced it:** nothing recorded. The reason in the record is Orca's example: "a simpler editor on the phone, as Orca has". The resolution also says the question put to Daniel wrongly claimed both apps took this fallback.
- **Following the apps would be:** the apps differ; in common is that neither puts a desktop-grade editor on the phone (inferred).

### [8a] Point 8: access can be given to something that is not a device, such as a bot or a Plugin, and is checked on every request; Pairing is widened for it later

- **DM Bench:** a bot or a Plugin gets its own access, checked like a phone's.
- **T3 Code:** gives a bot its own access. Its command line issues one marked as a bot: `apps/server/src/cli/thread.ts:309` `client: { deviceType: "bot" },`; an outside agent is approved by the user with a level (`docs/user/outside-agents.md:32-33`, user doc: "**Read only**: Inspect projects, threads, providers, and models.") and every request to `/mcp` is checked (`apps/server/src/mcp/McpHttpServer.ts:449-451` "(yield* registry.resolve(token)) ??" ... "clients.value.authenticate(request)"). It has no Plugins.
- **Orca:** gives a Plugin its own access: the user approves a list of rights and each call is checked, `src/main/plugins/workers/host-api/plugin-host-methods.ts:80` "code: 'capability_denied',". It gives a bot on the command line no access of its own: on the same computer the command line uses the Host's one owner token (`src/main/runtime/rpc/server/runtime-rpc-request-admission.ts:243-244` "if (request.authToken === this.authToken) {" / "return { request, callerScope: OWNER_RPC_CALLER_SCOPE }"), and from another computer it pairs like a device (lead: earlier scout report, `src/cli/runtime/client.ts`).
- **Class:** mix. Separate access for a bot is T3 Code's part; separate access for a Plugin is Orca's part.
- **What forced it:** a sentence of `VISION.md:128`: "I would like to be able to provide our app as an MCP or API then to those bots as well." (For Plugins: ADR 0011, they reach DM Bench only through a declared door.)
- **Following the apps would be:** every caller is checked on every request; T3 Code shows a bot with its own grant, Orca a Plugin with its own grant (inferred).

### [8b] Point 8: both doors, an MCP server and a command line, fit, and each would reach the same Host functions through the same access check

- **Class:** both, for the rule that any bot door ends in the same Host functions behind a check. The apps differ in which doors they have; DM Bench has not chosen one.
- **T3 Code:** has both, and the command line goes through the MCP server: `apps/server/src/cli/thread.ts:316` `endpoint: new URL("/mcp", origin).href,`.
- **Orca:** has a command line and no MCP server of its own; the command line calls the same methods as the clients: `docs/ARCHITECTURE.md:38` (design note) "cli -- Unix socket / named pipe --> main".

### [8c] Point 8: whether a command line alone is enough is carried to "Order of the vertical slices after the first"

- **Class:** no decision to compare. It is left open for a later ticket.

