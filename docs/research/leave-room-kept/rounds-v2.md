# The rounds after the check: 14 entries on the leave-room verdicts that follow neither app

For [Which leave-room verdicts that follow neither app are kept](https://github.com/DanielMulec/DM_Bench/issues/33), 26 December 2026. This replaces `rounds.md`, the draft the three reviewers checked (`review-q01-q03-q05.md`, `review-q04-q06-q08-q12.md`, `review-q07-q09-q10-q11-q13-q14.md`). The draft's question numbers are given in brackets, because the reviews use them.

Everything about the two apps is read in the clones (T3 Code `fa1b6d7f`, Orca `bcf5e20a`), not run. Paths are relative to `references/t3code` and `references/orca`. "Opened" marks a line this session read itself; every other citation is a reviewer's or the research worker's.

Round 1 has twelve questions. Round 2 has two, which depend on the answer to Q1.

## What the check changed

- **Usage per Model (draft Q1)**: the draft said neither app can say how much each Model used inside one session. Orca keeps that for Codex in its statistics from the harness's history (`src/main/codex-usage/types.ts:78-97`, opened). The proposal changed from "keep" to "as both", and the question moved to round 2 because it depends on where the figures come from.
- **Source of usage figures (draft Q2)**: added that Orca also reads history only after the user turned it on, that T3 Code keeps what it read for 92 days, that Orca's Claude statistics are rebuilt from the files still found, and that neither app tells use through the app from use in a terminal. The proposal no longer says that use in a terminal is counted "yes"; `VISION.md`, line 94, speaks of usage "through our apps".
- **Harness Contract (draft Q4)**: added that both apps do cross a process boundary in places, with a narrower protocol written for that case.
- **What an adapter is handed (draft Q5)**: "works in no other folder" was wrong; both apps hand over a starting folder and can grant more folders. Who works the folder out is now the point.
- **A child's answer (draft Q6)**: "a new turn is the default" was too strong for T3 Code, which can put the answer into a running turn. Orca's 30 minutes belong to `ask --wait`; `check --wait` defaults to two minutes.
- **Skills (draft Q7)**: the draft proposed Orca's installer. Both apps also hand skills to a chat when it starts, so the proposal is now "keep".
- **A Plugin's interface on the phone (draft Q8)**: Orca shows plugin panels in its desktop window only, not in its browser client. T3 Code's phone app shows MCP Apps, which are interfaces from outside.
- **Hooks, settings, mail bridge, today view, phone editor (draft Q9, Q10, Q11, Q13, Q14)**: each "neither app has it" holds when stated narrowly; what each app has near it was added.
- **Module-added kinds of Session Item (draft Q12)**: the draft proposed "keep". Both apps show interactive displays from outside in a chat without a new kind of entry, attached to a tool call. The proposal is now what both share.

---

# Round 1

## Q1 - Where usage figures come from (entry 4b, draft Q2)

Today's record: usage screens are built only from what DM Bench saved itself.

- T3 Code: builds its Usage screen by reading each harness's own history files on the server, only for harnesses the user turned on and allowed. It keeps what it read for 92 days by default, so Claude Code's 30-day cleanup does not remove it. The screen shows tokens per harness, per model and over time, and no figures per thread or per project.
- Orca: also reads the harnesses' own history files, after the user turned tracking on. Its Stats show totals per day, per model, per project and for recent sessions. Its Claude statistics are rebuilt from the files still found.

Both therefore count use in a terminal too, and neither tells it apart from use through the app.

Proposal: As both: the usage screens read each Harness's own history files on the Host, and DM Bench keeps what it has read, as T3 Code does. "Only from what DM Bench saved" is dropped. The screens are designed with telemetry, and nothing changes in vertical slice 1. Yours to weigh: this leans on each harness's own file format, which can change between versions; both apps accept that for usage. Your vision's "active by default" stays, where both apps start with it off. Whether use in a terminal is shown stays with the design of telemetry.

Sources: T3 Code `apps/server/src/usage/UsageService.ts:744` (opened: "Only enabled instances, and only those the user allowed; the rest are never read."); `docs/user/usage.md:13-14` (opened: "Servers keep scanned usage history for **92 days** by default (preserving Claude history after Claude's 30-day cleanup)"); `packages/contracts/src/usage.ts:59-79` (opened: day, hour, provider, model, a count of sessions); `apps/server/src/usage/UsageService.ts:2082-2103`. Orca `src/main/claude-usage/store.ts:44-55` (opened: `enabled: false`); `src/main/claude-usage/scanner.ts:97`, `:286-301` (opened); `src/renderer/src/components/stats/ClaudeUsageDetails.tsx:31-82`; `src/main/usage/reporting/range-query/usage-scope-filters.ts:3-14`. That a deleted file's usage drops out of Orca's Claude statistics is the reviewer's inference.

## Q2 - What of the Harness Contract is declared as data (entry 3a, draft Q4)

Today's record: every operation of the Harness Contract and every Session Item is declared as data that could be sent to another process, so that a Harness Adapter could one day run outside the Host, for a Plugin that brings a Harness.

- T3 Code: what a harness reports is declared as data. The server calls its adapters as ordinary code. Where work really crosses to another process it has a narrower message protocol for that case: ACP for ACP agents, and one of its own for its Cursor worker. A harness the user adds comes by configuration, as an ACP agent.
- Orca: the same split: the entries are declared as data and the adapters are called as code. It has a narrower protocol of its own where a separate program keeps an agent running across a restart of the host. Harnesses from a plugin are planned as data and refused today.

Proposal: As both: what a Harness reports (Session Items, Capabilities, Harness Options, Slash Commands) is declared as data, and the Harness Adapter's operations are ordinary code inside the Host. A Harness Adapter that one day runs outside the Host gets a message protocol written for it then, as both apps did for their cases. A Harness a user adds comes through ACP by configuration, as in T3 Code, which the record already names. This changes one rule for vertical slice 1: "every operation and every Session Item is declared with Effect's Schema" becomes "every Session Item and everything a Harness Adapter declares".

Sources: T3 Code `packages/provider-core/src/server/ProviderAdapter.ts:903-909` (opened), `:1151-1169`; `packages/provider-cursor/src/server/CursorAgentSdkWorkerProtocol.ts:68-80`, `:335-340` (opened: one JSON message per line); `docs/user/providers-acp.md:3`, `:11`. Orca `src/main/native-chat/agent-session-wire/providers/structured-agent-session-adapter.ts:154-155`; `src/main/daemon/protocol/daemon-provider-relay-protocol.ts:1-4` (opened: "Frozen relay RPC set"); `src/main/provider-relay/host-daemon-provider-relay-route.ts:26-38` (opened: chats "outlive a restart or update of the host"); `src/shared/plugins/contributions/plugin-contribution-points.ts:114-119`, `:251`. Neither app states why its adapter interface is code (the reviewer's search).

## Q3 - What a Harness Adapter is handed (entry 23e, draft Q5)

Today's record: a Harness Adapter learns only which folder to work in, never which Project.

- T3 Code: the server works out the folder (the thread's worktree, else the project's folder) and hands it to the adapter together with the thread, project included. Its Codex adapter uses the project to remember "Always allow in this project".
- Orca: shared code works out the folder and sets it; an agent's own part "never sets" it. That part also gets the session's record, and uses the workspace to choose which tools the chat gets. When a pinned folder is gone, Orca refuses to start rather than move the chat.

Proposal: What both share: the Host works out the Session's Working Folder and hands it to the Harness Adapter, which never works it out itself. The Harness Adapter may also be told which Session and Project it works for. It stays wording in the spec, with no test.

Sources: T3 Code `apps/server/src/orchestration-v2/RuntimePolicy.ts:156-181` (opened); `packages/provider-core/src/server/ProviderAdapter.ts:668-672` (opened); `apps/server/src/orchestration-v2/Adapters/CodexAdapter.ts:7774-7797` (opened). Orca `src/main/runtime/agent-session/launch/agent-session-launch-directory.ts:44-56` (opened); `src/main/runtime/agent-session/launch/structured-agent-launch-composition.ts:1`, `:256` (opened: "agent parts add only agent-specific inputs and never set cwd"); `src/main/mcp-servers/session-mcp-launch.ts:111`, `:143`. Both can grant an adapter further folders (T3 Code `CodexAdapter.ts:920-926`, Orca `src/main/claude/structured/launch/claude-discovery-options.ts:27-35`, opened).

## Q4 - How the answer of a Session that another Session started arrives (entry 1b, draft Q6)

Today's record: it always arrives as a new Turn, never inside a tool call that waits. No reason is recorded.

- T3 Code: by default the asking agent does not wait, and the answer is delivered to its thread afterwards: queued as a message, or put into the running turn where the harness can take it without being interrupted. The agent can instead wait inside the call, 45 seconds at most; a wait that runs out does not stop the child.
- Orca: the worker's report is mail for the asking agent. By default the agent ends its turn and Orca queues the report as a turn. The agent can instead wait for mail with a time limit: two minutes unless set, and up to 30 minutes for the answer to a question.

Proposal: What both share: by default the asking agent does not wait and the answer is handed to its Session afterwards. It may instead choose to wait for a limited time, and a wait that runs out does not stop the child. "Never" is dropped. Nothing of this is in vertical slice 1.

Sources: T3 Code `packages/contracts/src/orchestratorMcp.ts:211-218` (opened); `apps/server/src/orchestration-v2/Orchestrator.ts:9373-9385` (opened), `:9468-9525`; `apps/server/src/mcp/OrchestratorMcpService.ts:2513-2573`. Orca `docs/site/content/docs/cli/orchestration.mdx:64`; `src/main/runtime/orchestration/mailbox/structured-pointer/structured-mailbox-pointer-host.ts:281-285` (opened); `src/cli/specs/orchestration.ts:68`, `:247` (opened); `src/shared/orchestration/mailbox/orchestration-message-wait-timeout.ts:1`.

## Q5 - A Plugin's interface in the Phone App (entry 10b, draft Q8)

Today's record: the Phone App shows a Plugin's screen too, as a web page inside the app.

- T3 Code: has no plugins. Its phone app does show interfaces from outside in a web view: MCP Apps from a tool server, and pages an agent made.
- Orca: shows plugin panels in its desktop window only. Its phone app has none ("mobile has no plugins"), and its browser client has none either ("Desktop-only: plugins run in the desktop app").

Proposal: As Orca: a Plugin's interface is not shown in the Phone App. Whether it ever is shown there is decided with the Plugin contract, which is outside this map. Nothing is built either way. "Keep" keeps the web view on the phone.

Sources: T3 Code `apps/mobile/src/features/threads/McpAppWebView.tsx:216-222` (opened); `apps/mobile/src/features/threads/HtmlRenderWebView.tsx:147`; `CONTRIBUTING.md:28`. Orca `mobile/src/files/session-documents/mobile-file-language.ts:3` (opened); `src/renderer/src/web/preload-api/host-capabilities/web-plugins-api.ts:3-13` (opened); `src/main/runtime/rpc/callers/rpc-caller-scope.ts:65-67`; `docs/reference/plugin-isolated-frames.md:14-33`, `:74-83`. In DM Bench a browser gets the same interface build as the Window (ADR 0007), so this question is about the Phone App only.

## Q6 - Whether a Module adds kinds of Session Item of its own (entry 2b, draft Q12)

Today's record: generative UI, and a view such as the Kanban board shown inside a Session, come from a Module that adds Session Items of a kind of its own through the Core. A Slot decides who draws them, added when first needed.

- T3 Code: one fixed list of kinds, and no part adds one. An interactive display from outside (an MCP App from a tool server, a page the agent made) is attached to a tool call and drawn in a sandboxed frame. No board inside a chat.
- Orca: the same: one list, and a display rides on a tool call or on a marker line in the reply. Its Kanban board is a drawer in the sidebar, not in a chat.

Proposal: What both share: the kinds of Session Item stay one list in the Core, and no Module adds a kind. Generative UI and a Module's view inside a Session ride on a tool call. The Slot for who draws such a display stays, added when first needed; that part is DM Bench's own and follows from the Module rules you kept. A view the user opens inside a Session without a Harness calling a tool is in neither app and is designed with that feature. Nothing is built in vertical slice 1. What you kept on 25 December about a switched-off Module then reads: its displays show as the plain tool call. "Keep" keeps Modules adding kinds of their own.

Sources: T3 Code `packages/contracts/src/orchestrationV2.ts:2493-2508`; `apps/web/src/session-logic.ts:778-791` (opened: an `mcp-app` display row made from a `dynamic_tool` item); `apps/web/src/components/files/BrowserDocumentFrame.tsx:547-548`. Orca `src/shared/agent-session/journal/agent-session-journal-schemas.ts:163-175` (opened: `mcpApp` on `tool-call`), `:244-249` (opened); `src/renderer/src/components/native-chat/mcp-apps/NativeChatMcpApps.tsx:128` (opened); `src/shared/native-chat/visuals/native-chat-visual-directive.ts:1`; `src/renderer/src/components/sidebar/index.tsx:399-409`. `VISION.md`, lines 39 and 45 to 47, ask for modularity and for a separate view that can be launched inside the chat, and name neither a new kind nor a Slot (the reviewer).

## Q7 - How a skill added once reaches the Harnesses (entry 15b)

Today's record: a skill is added once in DM Bench and handed to each Harness when a Harness Conversation starts, without writing into the harnesses' own skill folders. A probe on 24 December showed that Claude Code, Codex, Antigravity and Pi each accept that.

- T3 Code: has no way to add a skill for all agents. It hides skills for three agents by telling each one when a chat starts, without editing files, and it can load a Claude plugin folder at the start.
- Orca: does both. Its Skills page installs a skill into folders it shows first, as links to one shared folder or as copies, and records what it wrote so that it can update or remove it. It also hands skills to a chat when it starts: its own, and the skills linked to a bot.

Proposal: Keep: handed over at the start, which both apps do for skills they bring to a chat themselves. Orca's installer puts a skill into the harnesses themselves; that belongs to managing a Harness's own setup (Q9) and is designed there. "As Orca" switches to installing into the folders. Not in vertical slice 1.

Sources: T3 Code `docs/user/tools.md:118-120` (opened); `apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:3135-3137`, `:3262-3275` (opened). Orca `docs/site/content/docs/cli/skills.mdx:77-78`, `:85`, `:93` (opened); `src/main/skills/bundled-skill-install/bundled-skill-plan.ts:177-183` (opened); `src/main/skills/transaction-state/skill-install-provenance.ts:12-28`; `src/main/claude/structured/launch/claude-discovery-options.ts:26-38` (opened); `src/main/codex/structured/launch/codex-structured-skill-roots.ts:15`, `:30-65`. The probe: `research-harness-extension-points.md`, lines 8 and 115; its table says Codex takes extra skill folders "for the whole server process".

## Q8 - Hooks added once for every Harness (entry 15c, draft Q9)

Today's record: a hook is added once in DM Bench and handed to each Harness when a Harness Conversation starts. The reason is `VISION.md`, line 29: "users only need to add things like MCP skills, hooks, whatever, only once through our app".

- T3 Code: has no place for a user to add hooks. It passes hooks of its own to Claude Code when a chat starts.
- Orca: has no way to add a harness's hook once. It installs its own status hooks into the harnesses' files, passes a hook of its own to some Claude chats, and lets a plugin declare a hook that runs around agents in its terminals.

Proposal: Keep. The vision asks for hooks added once and neither app has that, so the design is free. Handing hooks over at the start is in both. Not in vertical slice 1.

Sources: T3 Code `apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:3112-3133` (opened). Orca `src/main/claude/hook-service.ts:221-235` (opened); `src/main/claude/claude-structured-read-only-options.ts:46-61` (opened); `docs/reference/plugin-host-api.md:419`; `src/renderer/src/components/settings/agents/behavior/AgentStatusHooksSetting.tsx:34-36`.

## Q9 - Who reads and writes a Harness's own settings (entry 21, draft Q10)

Today's record: DM Bench gets views and editors for each Harness's own settings, and the Harness Adapter is the part that reads and writes its Harness's files. You kept the editors on 25 December, on `VISION.md`, line 132: "I want to be able to modify all settings, skills, MCPs etc. inside the coding agents". ADR 0016 allows such a write only when the user's action names it. Asked here is the route.

- T3 Code: has no general editor for a harness's settings. It lists the MCP servers found in the agents' own files, copies one into its own list or switches one off inside T3 Code, and "never changes those files".
- Orca: has no general editor either. It handles single parts: it moves an MCP server out of the agents' settings with a backup of each file, keeps its own MCP entries in some agents' files after asking, and opens a settings file for editing.

Proposal: Keep. The vision asks for something neither app has, so the design is free. The route follows from a rule you kept on 25 December, that no code outside a Harness Adapter checks which harness is running: only the Harness Adapter knows its Harness's files.

Sources: T3 Code `docs/user/tools.md:14-18` (opened); `apps/web/src/components/settings/ToolsSettingsPanel.tsx:1015-1052`; `apps/server/src/mcp/AgentMcpServers.ts:415`. Orca `docs/site/content/docs/agents/mcp-servers.mdx:51`, `:55` (opened); `src/main/mcp-servers/agent-configs/agent-mcp-config-removal.ts:133`; `src/renderer/src/components/settings/repository/mcp/use-repo-mcp-configs.ts:227-245`. In both apps the code that reads the agents' MCP files is central, not inside each adapter (the reviewer).

## Q10 - A mail bridge as a Plugin (entry 9, draft Q11)

Today's record: email reaches a Session through a Plugin the user installs. The reason is `VISION.md`, lines 122 to 124: "One such plugin I imagine: A mail bridge ... safely restricted so only I as the user paired with the e-mail bench can actually trigger it."

- T3 Code: has no route from email into a chat, and no plugins. An outside program the user approved can start and message threads through its MCP server, and webhooks start workflows.
- Orca: has built-in connectors, such as Telegram and Slack, that carry a conversation with a bot. For Google it is "Not a place to ask": new mail can start an automation. A plugin cannot send into a chat.

Proposal: Keep. The vision names the mail bridge as a Plugin, and neither app has a route from email into a chat. What it may call is designed with the Plugin contract, outside this map.

Sources: T3 Code `docs/user/outside-agents.md:30-37` (opened); `docs/user/workflows.md:88`; `CONTRIBUTING.md:23`, `:28`. Orca `docs/site/content/docs/bots/connectors.mdx:39`, `:70` (opened); `src/main/google/google-trigger-runtime.ts:56-65` (opened); `docs/reference/plugin-host-api.md:13-56`; `src/shared/plugins/contributions/plugin-command-actions.ts:4-21`.

## Q11 - A today view as a Module (entry 14, draft Q13)

Today's record: a view of its own with the date, the Projects last worked on, where you left off, what needs you and what is running, built as a Module. The reason is `VISION.md`, line 49.

- T3 Code: has no today page. Threads in the sidebar carry "Needs you" and "Working", there is a switcher for recent threads, and its start opens a draft in the most recent project.
- Orca: has no today view. Its desktop has an Agents feed that is on by default, with finished work, blocking questions and running agents, and a picker for recent chats and workspaces. Its phone's home has "Needs you" and "Working".

Proposal: Keep. The vision asks for the whole view and neither app has it. It is a Module because every built-in part is one, as you kept on 25 December.

Sources: T3 Code `apps/web/src/components/Sidebar.logic.ts:1279`, `:1316`; `apps/web/src/routes/_chat.index.tsx:72-85` (opened in part); `apps/web/src/components/recentThreads/RecentThreadSwitcher.tsx:298`; `apps/mobile/src/features/home/HomeScreen.tsx:1033-1041`. Orca `docs/site/content/docs/activity.mdx:6-8`, `:14-16` (opened); `mobile/src/home/MobileHomeFeedAgents.tsx:138`, `:165`; `src/renderer/src/components/worktree-jump/results/use-worktree-jump-palette-list-entries.ts:124-144`.

## Q12 - A real code editor on the phone (entry 7a, draft Q14)

Today's record: the code editor on the phone is meant to be Monaco or CodeMirror 6 in a web view, chosen after a probe of both on the Pixel 6, with a plain editor as the fallback. The reason is `VISION.md`, line 35, which asks for an editor "equal to the power of the one in VS Code" and names CodeMirror 6 for mobile.

- T3 Code: its phone apps show code and do not edit it. Its web app edits code with an editor of another make, neither Monaco nor CodeMirror.
- Orca: its phone edits code in a plain text field and checks on saving that the file has not changed on disk. Monaco is in its desktop window.

Proposal: Keep. The vision asks for it and neither phone app has it. The probe on the Pixel 6 comes before the editor's vertical slice is designed, and the fallback stays Orca's plain text field.

Sources: T3 Code `apps/mobile-nitro/src/features/files/FileScreen.tsx:521-533`; `apps/web/src/components/files/FilePreviewPanel.tsx:44-50` (opened: `@pierre/diffs/edit`). Orca `mobile/src/files/preview/MobileFilePreviewEditableSource.tsx:49-57` (opened); `mobile/src/files/preview/mobile-worktree-file-save.ts:39-51`; `src/renderer/src/components/editor/panel/EditorEditFileSurface.tsx:276`. That a phone's browser can reach T3 Code's web editor is the reviewer's inference.

---

# Round 2, after Q1 is answered

## Q13 - Whether a Turn's usage is saved per Model (entry 4a, draft Q1)

Today's record: a Turn keeps one set of token figures for each Model that worked in it, never added together. The reason is `VISION.md`, lines 98 to 102: tokens per coding agent, per LLM, per chat session, per project, "And all of that mixed and matched".

- T3 Code: saves on the turn the main agent's totals, the names of its models, and one figure for all other work such as subagents and compaction. Figures per model come from the harness's history.
- Orca: saves on the turn only how full the context is. Figures per model come from the harness's history; for Codex it keeps there how much each model used inside one session.

Proposal if Q1 is "as both": As both: a Turn saves totals as T3 Code does, and figures per Model come from the Harness's history. If Q1 is "keep", this stays as recorded, because DM Bench's own figures are then the only ones.

Sources: T3 Code `apps/server/src/provider/ClaudeTurnTokenUsage.ts:205-221` (opened: "The result omits subagent and compaction work that the process-wide ledger records."); `packages/contracts/src/providerRuntime.ts:58`, `:65`, `:69`; `apps/server/src/provider/Drivers/claudeUsage.ts:98-120`. Orca `src/shared/agent-session/journal/agent-session-journal-schemas.ts:237-242`; `src/main/codex-usage/types.ts:78-97` (opened: `modelBreakdown`, `locationModelBreakdown`); `src/main/usage/rollups/scoped-recent-session-rows.ts:13-33`.

## Q14 - The check in vertical slice 1 that usage is saved per Model (entry 23a, draft Q3)

Today's record: one check, inside a test that exists anyway, that the figures are kept per Model.

- T3 Code: checks the shape it saves, inside a scenario it tests anyway.
- Orca: checks the context reading it saves on a turn.

Proposal: What both share: one check, inside a test that exists anyway, of whatever shape Q13 decides.

Sources: T3 Code `apps/server/testkit/fixtures/claude_nested_subagent_model/output.ts:60-70`; `apps/server/src/provider/TurnTokenUsage.test.ts:152-158`. Orca `src/main/native-chat/agent-session-timeline/turn-context-usage-throttle.test.ts:413-452`.
