# Departures from T3 Code and Orca: how the rest of the vision is meant to fit the architecture

Area: ticket "Does the architecture leave room for the rest of the vision" (issue 13), points 1 to 26. No ADR was added by this ticket. Apps read in code, not run: T3 Code at commit fa1b6d7f, Orca at bcf5e20a. Paths given for T3 Code are relative to `references/t3code`, paths given for Orca to `references/orca`.

## 1. Count

51 entries in all.

- both: 13
- T3 Code only: 5
- Orca only: 9
- mix: 1
- neither, solved differently: 15
- neither, not in the apps: 2
- no decision to compare: 6

So 32 entries are departures (they follow one app or neither), 13 follow both, and 6 have nothing to compare.

The number in square brackets on each heading is the point of the ticket's resolution; a letter marks one of several decisions inside that point.

## 2. The departures

Ordered by how much of DM Bench would be built differently if the decision were changed to what the apps do, largest first. The order is my judgement (inferred), not a measurement. Where the two apps differ, "how much would change" depends on which of them one follows, so those entries are the hardest to place.

### [26] Point 26 (and ADR 0009): the Phone App is a second interface built in React Native, and Daniel keeps it

React Native is a way to build phone apps with native screen parts, written in TypeScript.

- **DM Bench:** the phone gets its own screens in React Native, not the web interface inside a phone app.
- **T3 Code:** does this. `apps/mobile/package.json:128` `"react-native": "0.88.1",` (with Expo, `:84`). Its design note says a second app without React Native is to replace it: `docs/internals/18_client-parity.md:9` "**`apps/mobile-nitro`**, the Nitro UI client that will supersede `apps/mobile`." That app calls itself a trial and says "React Native is not involved." (`apps/mobile-nitro/README.md:1,4`).
- **Orca:** its phone app is written in React Native (`mobile/package.json:73`), but the session and files screens are a web page that the desktop sends to the phone: `mobile/app/h/[hostId]/session/[worktreeId].tsx:31` "// The desktop serves the bundle. The web session scopes workspace calls to the execution host.", and `mobile/app/h/[hostId]/files/[worktreeId].tsx:45` mounts the same shell. The shell is a native view (`mobile/src/mobile-web-shell/MobileWebShellScreen.tsx:405` "<OrcaMobileWebShellView") that holds the phone's web view (`mobile/modules/orca-mobile-web-shell/ios/MobileWebShellDocument.swift:251` "webView = WKWebView(frame: .zero, configuration: configuration)").
- **Class:** T3 Code only, for the app as it ships today. Orca draws its main screens from a delivered web page, and T3 Code plans to leave React Native.
- **What forced it:** Daniel's own choice, against the recommendation of the web interface bundled into a phone app (ADR 0009: "The recommendation was the web interface of ADR 0007 bundled into a phone app ... Daniel chose React Native, following T3 Code and Orca, when the record said both phone apps were built that way"). The resolution adds: "Daniel keeps React Native." His own words are not quoted there.
- **Following the apps would be:** the apps differ for the session screen; in common today is a React Native app around the phone screens (inferred).

### [21] Point 21: managing a Harness's own settings from DM Bench: the Harness Adapter reads and writes the settings files, as an operation it declares through a Capability

A Capability is something a harness's adapter says it can do.

- **DM Bench:** DM Bench will get a way to view and change each harness's own settings; ADR 0002 keeps only sign-in credentials out of it.
- **T3 Code:** no editor for a harness's settings files found (lead: earlier scout; my search of the adapter and provider code for file writes showed sign-in helpers, installers and caches, not a settings editor; the hit list was not read in full). For MCP it copies a server into its own list and leaves the file alone: `docs/user/tools.md:16-17` (user doc) "T3 Code never changes those files."
- **Orca:** no settings editor for harness files either (the settings screens' folder list has no such page; a search of them for "CLAUDE.md", "memory editor" and editing `settings.json`/`config.toml` found nothing). It does write harness files for particular jobs, for example moving MCP servers out: `docs/site/content/docs/agents/mcp-servers.mdx:55` (user doc) "**Move to Orca** adds the server to Orca's list and removes it from those agents' settings, keeping a backup of each file it edits."
- **Class:** neither, not in the apps.
- **What forced it:** a sentence of `VISION.md:132`: "I want to be able to modify all settings, skills, MCPs etc. inside the coding agents (Claude Code, Codex, Antigravity, Pi etc.) as well." ADR 0015, decided later, limits when such a write may happen.
- **Following the apps would be:** no general editor for harness settings in DM Bench (inferred).

### [4b] Point 4: the Session Record is the only source of usage figures

- **DM Bench:** usage screens are built from what DM Bench recorded itself, not from the harnesses' own files.
- **T3 Code:** builds its Usage screen from each harness's own history. T3 `docs/user/usage.md:13` (user doc): "**Usage access**: T3 Code reads an agent's local history only for agents you have turned on and allowed." In code the readers are the drivers of kind "scan": `apps/server/src/usage/UsageService.ts:120-121` "const scanReaders = BUILT_IN_USAGE_DRIVERS.flatMap((driver) =>" / `driver.usage?.kind === "scan" ? [{ driver, reader: driver.usage }] : [],`.
- **Orca:** the same kind of source. Orca `src/main/runtime/rpc/methods/host-management/usage-analytics.ts:5` (code): "// The host that holds the agent transcripts computes their usage; clients only read it."
- **Class:** neither, solved differently. Both read the harnesses' transcripts (their saved conversation files), so they also count use from a terminal.
- **What forced it:** an earlier decision: ADR 0004 (DM Bench owns the Session Record and everything it shows comes from it).
- **Following the apps would be:** usage figures come from reading the harnesses' own history files on the Host, with the user's permission in T3 Code's case (inferred).

### [7a] Point 7: the code editor on the phone is meant to be Monaco or CodeMirror 6 in a web view, chosen after a probe of both on the Pixel 6

Monaco (the editor inside VS Code) and CodeMirror are ready-made code editors written for web pages. A web view is a web page shown inside a phone app.

- **DM Bench:** the plan is a real code editor on the phone; which one is chosen when it is built, after trying both.
- **T3 Code:** its phone app has no code editor; files are for reading. No `package.json` in the clone's root or `apps/` names Monaco or CodeMirror (searched), and the one place the React Native phone app writes a project file that I found saves a proposed plan: `apps/mobile/src/features/threads/ProposedPlanCard.tsx:30` "const writeFile = useAtomCommand(projectEnvironment.writeFile, { reportFailure: false });". (Its trial second phone app has the same kind of use in `apps/mobile-nitro/src/features/thread/Timeline.tsx:1849`.)
- **Orca:** its phone uses a web view for its session and files screens, but edits code in a plain text field: `mobile/src/files/preview/MobileFilePreviewEditableSource.tsx:49` "<TextInput". Neither `mobile/package.json` nor the web page names Monaco or CodeMirror for the phone; Monaco is desktop only (`package.json:358` `"monaco-editor": "^0.55.1",`, root package; `mobile/package.json` has no match).
- **Class:** neither, solved differently. Neither phone app has a full code editor.
- **What forced it:** a sentence of `VISION.md:35`: "have, on the one hand, a code editor available that is equal to the power of the one in VS Code, made it be from Monaco or because of ThinkingMobile, made it be CodeMirror6."
- **Following the apps would be:** no full code editor on the phone: at most a plain text field (inferred).

### [14] Point 14: a today view is a Module with a view

- **DM Bench:** a separate screen showing the date, recent projects, where Daniel left off, what needs him and what is running.
- **T3 Code:** no today or dashboard page found. What needs you is shown as labels in the thread sidebar: `apps/web/src/components/Sidebar.logic.ts:1279` "label: waitsOnlyOnUserAction(thread) ? msg("Needs you") : msg("Awaiting Input")," and `:1316` "label: msg("Working"),". Its web routes list (`apps/web/src/routes/`) has Issues, Pull requests, Usage and Workflows pages and no today page.
- **Orca:** no today view, but screens that answer part of it. The phone's home has "Needs you" and "Working" sections: `mobile/src/home/MobileHomeFeedAgents.tsx:138` "title={t('agents.sections.needsYou', 'Needs you')}" and `:165` "title={t('agents.sections.working', 'Working')}". The desktop has an experimental inbox: `docs/site/content/docs/activity.mdx:14` "## Experimental Activity inbox".
- **Class:** neither, solved differently. Both surface what needs the user; neither builds a dated overview or a switchable module for it. If the decision is judged only as "a today view", it is `neither, not in the apps`.
- **What forced it:** a sentence of `VISION.md:49`: "one more thing I'd like is, for example, a today view that shows the current date, that shows the projects that I've been active on last, where I left off."
- **Following the apps would be:** show "needs you" and "working" in the session list or home screen, with no today view (inferred).

### [15b] Point 15: skills are added once and supplied the same way

A skill is a folder of instructions an agent can load.

- **DM Bench:** a user adds a skill once and every harness gets it when its conversation starts.
- **T3 Code:** cannot add skills. It can only hide them, and only on three agents: `docs/user/tools.md:118-119` (user doc) "`"disabledSkills": ["grill-me"]` hides those skills from agents on the environment." and "Only Claude, Codex and OpenCode apply it".
- **Orca:** adds a skill for many agents by copying it into each agent's own skill folder, not by supplying it at start: `docs/site/content/docs/cli/skills.mdx:78` (user doc): "Targets the agents Orca detects on the host plus the shared `.agents/skills` folder." Its Skills page installs shared skill bundles the same way, with the target folders shown before (`:85`).
- **Class:** neither, solved differently. T3 Code does not add skills; Orca writes files into the harnesses' folders.
- **What forced it:** a sentence of `VISION.md:29`: "users only need to add things like MCP skills, hooks, whatever, only once through our app and that those will then be automatically properly - as they should be - applied in claude Code, Codex, Anti-Gravity and so on".
- **Following the apps would be:** install a skill by copying it into each harness's skill folder (Orca), or not at all (T3 Code) (inferred).

### [9] Point 9: a mail bridge arrives as a Plugin whose program sends into a Session as an outside sender

- **DM Bench:** email reaches a Session through an add-on the user installs; the Session Record notes that the message came from outside.
- **T3 Code:** no email bridge and no Plugins. Outside things reach it through bots using its MCP server and through webhooks (web addresses another service calls) that start workflows: `docs/user/workflows.md:88` (user doc): "**Webhooks**: Run `t3 workflow hooks` to get each hook's secret path". Extensions and plugins are ruled out: `CONTRIBUTING.md:28` "Architecture overhauls (extensions, plugins, new connection methods)", listed under "Things we are explicitly NOT interested in" (`:23`).
- **Orca:** built-in chat connectors, not a Plugin: Telegram, Slack, Discord, iMessage and others send into a bot's chats, and new Google mail can start an automation. `docs/site/content/docs/bots/connectors.mdx:39` (user doc): "| Google      | Not a place to ask; it can start automations on new mail and upcoming events". Who may ask is limited: `:70` "By default, only the bot's Telegram owner can ask it questions or approve actions." Orca's plugin interface has no method that sends into a chat; it can type into a terminal (`terminal.sendText`) and launch or resume an agent (method table, `docs/reference/plugin-host-api.md:13-56`).
- **Class:** neither, solved differently. Both let the outside world start agent work, neither through a user-added Plugin. An email bridge as such is in neither.
- **What forced it:** a sentence of `VISION.md:124`: "A mail bridge, so I can communicate with everything without having to use any app, but sending an email for example to dmbench@danielmulc.com".
- **Following the apps would be:** build outside message sources into DM Bench itself (Orca's connectors) or behind a webhook or MCP door (T3 Code), with no Plugin needed (inferred).

### [13a] Point 13: the Kanban board synced to GitHub and GitLab is built as a Module

A Kanban board shows tickets as cards in columns. A Module is a part with its own code that no other part may use directly.

- **DM Bench:** the board is a separate, switchable part of DM Bench.
- **T3 Code:** no board. It has Issues and Pull requests pages (`apps/web/src/routes/_chat.issues.tsx`, `_chat.pull-requests.tsx`); a search for "kanban" and "board view" in the web app, the docs and the shared schemas found only an icon name (`apps/web/src/projectIconOptions.ts:19`) and unrelated "keyboard" matches.
- **Orca:** shows a GitHub Projects board as a draggable Kanban under its Tasks page: `docs/site/content/docs/review/github.mdx:72` (user doc): "Board project views render as a kanban you can drag cards across, and the drop writes the card's status field back to the project". The write-back is in code at `src/main/github/project-view/project-field-mutations.ts:73` "updateProjectV2ItemFieldValue(input: {". For GitLab its Tasks page has issue and merge request lists, not a board (same doc page; no GitLab board found). It is built into the app, not a part with a wall around it.
- **Class:** Orca only for having a board synced to a tracker (GitHub only). The Module wall itself is in neither app.
- **What forced it:** a sentence of `VISION.md:45`: "a proper Kanban board that will be synced to the GitHub or GitLab issue tracker".
- **Following the apps would be:** the apps differ: Orca shows the tracker's own board, T3 Code shows issue lists and no board; neither walls the feature off as a part (inferred).

### [24a] Point 24: no fake Harness Adapter

A fake Harness Adapter is a stand-in used only in tests, which plays back a prepared conversation instead of asking a real agent.

- **DM Bench:** there is none; a test that needs a Harness uses the real one.
- **T3 Code:** has several kinds of stand-in. A fake adapter for tests of what an agent is sent: `apps/server/testkit/CapturingCodexAdapter.ts:41` "export const makeCapturingCodexAdapter = (". Recorded conversations replayed through the real adapters: `docs/internals/15_testing.md:22` (design note) "**Recorded provider replays (`apps/server/replays/<Provider>.replay.test.ts`):** Transcript replay suites live here". A free replaying agent for trying the app: `apps/server/scripts/dev-replay-agent.ts:4` "A free ACP agent for dev servers. It plays recorded ACP transcripts with simulated".
- **Orca:** also uses stand-ins. A scripted adapter for tests of the host: `src/main/native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture.ts:106` "const scripted: StructuredAgentSessionAdapter = {". A real Claude SDK talking to a pretend program: `src/main/claude/relay/claude-kept-agent-query.contract.test.ts:13` "A real SDK query over a stand-in child". Its test setup even blocks tests from starting real agent programs by default: `config/scripts/test-runtime/environment/vitest-real-agent-cli-guard.ts:8` "// orphan loop, so stand-ins shadow those names and fail the test that reached them." (`:9` starts the list of blocked names, `claude` among them).
- **Class:** neither, solved differently. Both test with fakes; DM Bench decided not to.
- **What forced it:** Daniel's own choice, against the recommendation of a test-only Harness Adapter that replays a recorded conversation: "I don't want to spend time on a fake harness adapter when it can be so much faster thanks to using the subscription".
- **Following the apps would be:** build stand-ins (a scripted adapter and recorded conversations replayed into the real adapter) so most tests run without an agent or a subscription (inferred).

### [24b] Point 24: tests that need a Harness run the real Claude Code on Daniel's subscription, on his Mac only

CI is the automatic test run on a server after each change.

- **DM Bench:** such tests use the real Claude Code and therefore cannot run in CI, which has no signed-in Claude.
- **T3 Code:** the tests that need an agent run on recordings. Real agents are run by separate scripts, to make those recordings (`apps/server/package.json:27` `record:claude-replay`) and to check behaviour live (`apps/server/scripts/verify-background-live.ts`); its evals, which call paid models with API keys, are not run in CI (`evals/README.md`, design note).
- **Orca:** real agent programs are blocked in unit tests unless a switch is set (`vitest-real-agent-cli-guard.ts:27-35`, among them `'ORCA_REAL_CLAUDE_CLI_TEST',` at `:29`). I found no test file in this clone that uses that switch for Claude: a search for `ORCA_REAL_CLAUDE` found only the two guard files.
- **Class:** neither, solved differently. Both keep real-agent runs as a side path next to tests that need no agent.
- **What forced it:** Daniel's own choice, against the recommendation: "I don't want to spend time on a fake harness adapter when it can be so much faster thanks to using the subscription".
- **Following the apps would be:** ordinary tests, also in CI, never need an agent; real Claude runs happen by hand when recordings are made or behaviour is checked (inferred).

### [17a] Point 17: files and Git go through the connection (ADR 0005)

- **DM Bench:** the Window has no private path to the disk; it asks the Host over the same connection a phone or browser uses.
- **T3 Code:** does this. File writes and Git actions are methods of the one connection: `packages/contracts/src/rpc.ts:551` "projectsWriteFile: "projects.writeFile",", `:613` `git.runStackedAction`, `:617` `review.getBranchCommits`.
- **Orca:** has two paths. For a local project its window calls channels inside the app that only it has: `src/renderer/src/runtime/files/mutations/runtime-file-mutation-client.ts:66` "await window.api.fs.writeFile(" and `src/renderer/src/runtime/source-control/git/runtime-git-status-client.ts:264` "return window.api.git.history({". For a paired server it uses the shared method `'files.write'` (`runtime-file-mutation-client.ts:101`).
- **Class:** T3 Code only.
- **What forced it:** an earlier decision: ADR 0005 (the Host is its own program and the Window is one more Client).
- **Following the apps would be:** the apps differ; what they share is that a remote client does files and Git through the host's connection (inferred).

### [2b] Point 2: generative UI and a board inside a Session come from a Module that adds Session Items through the Core, with a Slot for who draws a kind added when first needed

Generative UI means screens the agent makes up while it works. A Module is a part of DM Bench with its own code that other parts cannot touch; a Slot is a named place a Module fills.

- **DM Bench:** a separate part can add its own kind of item to a Session through the shared Core, and later claim the drawing of it.
- **T3 Code:** no module adds item kinds. All kinds are listed in one central schema (`packages/contracts/src/orchestrationV2.ts:2240` "function turnItemSchema...") and the web app branches on them centrally (`apps/web/src/session-logic.ts:359` "case "dynamic_tool":"). Its agent-made pages arrive through a tool call (`html_render`, or an MCP App from an outside server) and are drawn in a sandboxed frame: `apps/web/src/components/files/BrowserDocumentFrame.tsx:547-548` (code): "// Never allow-same-origin: the opaque origin keeps the page out of the app's session." / "sandbox="allow-scripts allow-forms"". No board or other app view inside a chat was found (no board exists at all, see 13a; inside-chat views rest on the earlier scout report).
- **Orca:** the same structure: one central list of kinds. Its bots feature does keep its own kinds in a separate file that the central list pulls in: `src/shared/agent-session/journal/agent-session-journal-schemas.ts:244` "...BOT_JOURNAL_ITEM_BODIES". That is a compile-time list, not something a part adds through a public door. Its agent-made pages come from a marker line in the reply text (`src/shared/native-chat/visuals/native-chat-visual-directive.ts:1` "::orca-visual{file="chart.html" title="Usage"}") drawn with `sandbox="allow-scripts"` (`src/renderer/src/components/native-chat/media/visuals/NativeChatVisualFrame.tsx:209-210`). No board inside a chat found.
- **Class:** neither, solved differently for the route. The board inside a Session is something neither app has (neither, not in the apps).
- **What forced it:** an earlier decision: ADR 0010, also point 5 of "What a module is" ("While DM Bench runs, a Module reaches another only through the Core").
- **Following the apps would be:** new item kinds and their drawing are added by editing one central list, and agent-made pages appear as sandboxed frames inside the chat (inferred).

### [1a] Point 1: DM Bench hands its own tools to a running Harness, through the list of MCP servers supplied when a Harness Conversation starts

An MCP server is a small program that offers tools to an agent in a standard way.

- **DM Bench:** Sessions talking to each other, a Harness using another as a subagent and a Harness controlling the Kanban board all go through DM Bench's own tools. The room for this is that the Harness Contract takes a list of MCP servers per Session at start, and a Turn can start without a user message.
- **T3 Code:** that route. It puts its own MCP server into every session. T3 `docs/internals/03_providers.md:75` (design note): "**T3 MCP tools.** Inject the thread's authenticated MCP server so agents can reach T3 tools, and". T3 `apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:3247-3249` (code, Claude): "mcpServers: {" ... "[CLAUDE_T3_MCP_SERVER]: {".
- **Orca:** hands its own functions to agents as its `orca` command line plus skills (instruction folders), not as MCP tools. It puts the session's identity into the agent's environment. Orca `src/main/runtime/agent-session/environment/structured-session-child-env.ts:106` (code): "[ORCA_AGENT_SESSION_ID_ENV]: sessionId,". Orca does supply a list of MCP servers to a new chat, but it is the user's list and a bot's own: `src/main/mcp-servers/session-mcp-launch.ts:1` "// Which MCP servers a new chat session gets from Orca, decided on the host that runs it: a bot's own". A search of `src` (tests excluded) for `new McpServer`, `McpServer(` and `tools/list` showed only client, bridge and relay code, no server of Orca's own functions (inferred from the hits).
- **Class:** T3 Code only. Orca gives its agents the same powers through a command line.
- **What forced it:** an earlier decision: point 13 of "The contract between DM Bench and a harness" ("Starting also takes a list of MCP servers DM Bench supplies for that Session").
- **Following the apps would be:** both let a running agent call the app's own functions and both start turns the user did not type; they differ on the door, MCP tools (T3 Code) or a command line (Orca) (inferred).

### [15c] Point 15: hooks are added once and supplied the same way

A hook is a small program a harness runs at set moments, for example before it uses a tool.

- **DM Bench:** a user adds a hook once and it works in every harness.
- **T3 Code:** no central place for hooks found (searched `hook` in `packages/contracts/src/settings.ts`; earlier scout searched the settings screens).
- **Orca:** no way to add a harness hook once. It has its own hooks that a Plugin declares once and Orca runs around agents in its terminals: `docs/reference/plugin-host-api.md:419` (design note): "An agent in an Orca terminal is about to run a tool. Claude Code waits for the answer: return `{ deny }` to refuse the call ... Other agents only report the call, so their results are ignored." Chat sessions are not named there.
- **Class:** neither, solved differently (Orca, partly and only for Plugins); T3 Code has nothing.
- **What forced it:** a sentence of `VISION.md:29`: "users only need to add things like MCP skills, hooks, whatever, only once through our app".
- **Following the apps would be:** not offering hooks added once for every harness, or only as DM Bench's own Plugin hooks (inferred).

### [10b] Point 10: in the Phone App a Plugin's interface is a web view

- **DM Bench:** the phone shows a Plugin's screen too, as a web page inside the app.
- **T3 Code:** no plugins, so nothing to show on the phone (`CONTRIBUTING.md:28`). Its phone app uses web views for agent-made pages only.
- **Orca:** plugin screens do not reach the phone. A case-insensitive search for `plugins.` in the phone's lists of allowed methods (`src/main/runtime/rpc/server/runtime-rpc-mobile-method-allowlist.ts`, `runtime-rpc-mobile-method-routing.ts`) found nothing, and a search of `mobile/` for plugin panel code (`pluginPanel`, `PluginView`, `plugins.list`, `plugins.panel`) found only a type check that mentions `plugins.panelAction` (`mobile/src/transport/rpc/rpc-operation-compile-fence.ts:116`), no screen that draws a plugin.
- **Class:** neither, not in the apps.
- **What forced it:** an earlier decision: ADR 0011 (a Plugin's interface part fills the same Slots as a Module, on every Client).
- **Following the apps would be:** Plugins show on the desktop and browser only (inferred).

### [1b] Point 1: the answer of a Session that another Session started arrives as a new Turn, never as a tool call that blocks

A tool call that blocks means the asking agent sits and waits inside one call until the answer is there.

- **DM Bench:** the answer of a child Session always comes back as a new Turn of the parent.
- **T3 Code:** a new turn is the default, and a blocking wait is also offered. T3 `packages/contracts/src/orchestratorMcp.ts:213` (code): "Default 'async'. 'wait' only if this turn needs the result. A question or approval ends the wait." The wait is at most 45 seconds (`:217` "At most 45 s. A timeout does not cancel the child."). In wait mode the answer comes through the blocking call: `apps/server/src/mcp/OrchestratorMcpService.ts:3596-3598` "// Async delegations wake the parent on every child terminal; wait" ... `completionWake: input.mode === "wait" ? "settled_only" : "always",`.
- **Orca:** the same shape, a wake by default and an optional blocking wait. Orca `docs/site/content/docs/cli/orchestration.mdx:64` (design note): "After starting workers, end your turn. Orca wakes the coordinator when a worker reports, asks, or stops." In code the message to a chat is queued as a turn: `src/main/runtime/orchestration/mailbox/structured-pointer/structured-mailbox-pointer-host.ts:284` "delivery: 'queue',". But `check` has `--wait`: `src/cli/specs/orchestration.ts:68` "--wait: block until a matching message arrives or --timeout-ms expires." and `ask --wait` blocks up to 30 minutes (`:247`). An agent running in Orca's terminal gets only a notice to run `check` and fetches the answer itself (`src/main/runtime/orchestration/mailbox/formatting/message-formatting.ts:236`).
- **Class:** neither, solved differently. Both default to what DM Bench decided, and both also let the agent wait inside a call, which DM Bench's "never" rules out. If "never" was meant as "not by default", this would be `both`.
- **What forced it:** nothing recorded. The resolution says only "Agreed here on top of that".
- **Following the apps would be:** a child's answer wakes the parent as a new turn, and an agent may also choose a time-limited blocking wait (inferred).

### [10a] Point 10: new interface options from a Plugin are a sandboxed frame in a Slot

A sandboxed frame is a walled-off web page inside the app's window that cannot reach the rest of the app.

- **DM Bench:** a Plugin's screen sits in a walled-off frame in a named place of the interface.
- **T3 Code:** has no plugins (`CONTRIBUTING.md:28`, above). Its way to change the interface is a custom frontend that replaces the whole of it with full rights: `docs/user/custom-frontends.md:5` (user doc): "A custom frontend runs with your desktop permissions." It does use sandboxed frames for agent-made pages and MCP Apps.
- **Orca:** does this: `docs/reference/plugin-isolated-frames.md:8` (design note): "Panel and custom-editor frames are `srcdoc` iframes sharing the main window's session." An iframe is such a frame.
- **Class:** Orca only.
- **What forced it:** an earlier decision: ADR 0011 (a Plugin's interface part runs in a sandboxed frame and fills the same Slots as a Module).
- **Following the apps would be:** the apps differ; Orca has plugin panels in sandboxed frames, T3 Code has only whole-interface replacement (inferred).

### [22] Point 22: a Plugin store is only a way of finding and fetching; a Plugin installs into a running DM Bench wherever it comes from (ADR 0011)

- **DM Bench:** installing from a link and installing from a store end in the same install, without a restart.
- **T3 Code:** has no plugins (`CONTRIBUTING.md:28`).
- **Orca:** does this shape. A plugin installs from a Git address or a folder (`docs/site/content/docs/plugins/overview.mdx:26` "## Install from a Git URL or folder"), and a catalogue is a list of such sources: `docs/reference/plugin-catalog.md:5` "The orca-catalog.json file that lists installable plugins and their releases." No restart is mentioned in its install steps (user doc, not run).
- **Class:** Orca only.
- **What forced it:** an earlier decision: ADR 0011 (a Plugin installs into a running DM Bench).
- **Following the apps would be:** the apps differ: Orca has this, T3 Code has nothing to add plugins to (inferred).

### [4a] Point 4: each Turn's usage is stored as the Harness reports it, per Model and unsummed

Usage means how many tokens (the units a model is billed and limited in) were spent.

- **DM Bench:** a Turn keeps one set of figures for each Model that worked in it, never added together.
- **T3 Code:** keeps figures per turn, added together. A turn holds the main agent's totals, a list of model names and one lump for everything else: T3 `packages/contracts/src/providerRuntime.ts:58` `usageScope: Schema.Literal("main_agent"),`, `:65` "models: Schema.optional(Schema.Array(TrimmedNonEmptyStringSchema))," and `:69` "// Provider-ledger counts beyond the main agent, such as native subagents and compaction.". For Claude it receives figures per model and adds them up: `apps/server/src/provider/ClaudeTurnTokenUsage.ts:125-126` "inputTokens += after.input - (before?.input ?? 0);" / "outputTokens += after.output - (before?.output ?? 0);".
- **Orca:** the chat record keeps how full the context window (the model's working memory) is, not spending per Model per turn: `src/shared/agent-session/conversation-context/agent-session-context-usage.ts:1` "// Context facts replace their namesake on the open/newest turn; readers use the newest row carrying each part." Its statistics are worked out later from the harness's own files, where a session row has one model: `src/main/claude-usage/types.ts:29` "model: string | null" (daily totals are split by model, `:43-46`).
- **Class:** neither, solved differently.
- **What forced it:** a sentence of `VISION.md:99`: "Tokens per LLM".
- **Following the apps would be:** not keeping per-Model figures for each Turn in the Session Record; per-model totals would come from the harness's own history files (inferred).

### [3c] Point 3: the cheapest later route for an added Harness is an ACP Harness added by configuration, through the separate ACP part

ACP is an open protocol many coding agents speak.

- **DM Bench:** a user would later add an ACP agent by entering settings, not by installing code.
- **T3 Code:** does this now. T3 `docs/user/providers-acp.md:3` (user doc): "T3 Code can run any coding agent from the official [ACP Registry](https://agentclientprotocol.com/get-started/registry) or any local ACP-compatible command."
- **Orca:** has a shared ACP part (`src/main/acp/`), but the set of agents is built in; I found no way to enter an ACP command of your own (searched `src` and `docs/site/content` for custom agent, custom ACP and "add an agent"). Its registry lookup (`src/main/acp/registry/acp-registry-catalog.ts:10`) serves agents Orca itself manages. Its plan for added harnesses is data in a plugin, not built: `docs/reference/plugin-manifest.md:283` (design note) "`agentHarnesses`: New coding-agent harnesses described as data: how to launch them and read their status."
- **Class:** T3 Code only.
- **What forced it:** an earlier decision: ADR 0003 (the ACP part is kept separate).
- **Following the apps would be:** the apps differ; both keep the ACP handling as its own part and both treat an added harness as something described by configuration or data, Orca only as a plan (inferred).

### [8a] Point 8: access can be given to something that is not a device, such as a bot or a Plugin, and is checked on every request; Pairing is widened for it later

- **DM Bench:** a bot or a Plugin gets its own access, checked like a phone's.
- **T3 Code:** gives a bot its own access. Its command line issues one marked as a bot: `apps/server/src/cli/thread.ts:309` `client: { deviceType: "bot" },`; an outside agent is approved by the user with a level (`docs/user/outside-agents.md:32-33`, user doc: "**Read only**: Inspect projects, threads, providers, and models.") and every request to `/mcp` is checked (`apps/server/src/mcp/McpHttpServer.ts:449-451` "(yield* registry.resolve(token)) ??" ... "clients.value.authenticate(request)"). It has no Plugins.
- **Orca:** gives a Plugin its own access: the user approves a list of rights and each call is checked, `src/main/plugins/workers/host-api/plugin-host-methods.ts:80` "code: 'capability_denied',". It gives a bot on the command line no access of its own: on the same computer the command line uses the Host's one owner token (`src/main/runtime/rpc/server/runtime-rpc-request-admission.ts:243-244` "if (request.authToken === this.authToken) {" / "return { request, callerScope: OWNER_RPC_CALLER_SCOPE }"), and from another computer it pairs like a device (`src/cli/runtime/client.ts:234` names a "pairing-code").
- **Class:** mix. Separate access for a bot is T3 Code's part; separate access for a Plugin is Orca's part.
- **What forced it:** a sentence of `VISION.md:128`: "I would like to be able to provide our app as an MCP or API then to those bots as well."
- **Following the apps would be:** every caller is checked on every request; T3 Code shows a bot with its own grant, Orca a Plugin with its own grant (inferred).

### [11] Point 11: the Host holds which Plugins are on, so an organisation's policy can sit there

- **DM Bench:** one place, the Host, decides which Plugins run; a company rule would be applied there.
- **T3 Code:** has no plugins (`CONTRIBUTING.md:28`). It does have an administrator's policy enforced by its server for other things: `docs/user/managed-policy.md:3` (user doc): "The T3 Code server enforces the policy for all connected clients (desktop, web, and mobile)."
- **Orca:** does this. Its team policy lists required and blocked plugins (`src/shared/orca-profiles/orca-cloud-team-policy-schema.ts:33` "requiredPlugins: z.array(z.string().refine(isQualifiedPluginKey)).optional(),", `:35` `blockedPlugins`), and the host's plugin service checks it (`src/main/plugins/plugin-service.ts:263` "!pluginPolicyBlockError(this.options, plugin.pluginKey) &&").
- **Class:** Orca only.
- **What forced it:** an earlier decision: point 9 of "What a module is" ("The Host holds the switch, so it is the same on every Client").
- **Following the apps would be:** the apps differ; both enforce administrator rules on the host, and only Orca has plugins for a rule to cover (inferred).

### [3a] Point 3: the Harness Contract is declared as data, with nothing in it that could not cross to another process

A process is a running program. "Could cross" means the contract could later be spoken between two programs, which a Plugin that brings a Harness would need.

- **DM Bench:** the contract's operations and Session Items are message shapes and streams only, so a Harness Adapter could one day run outside the Host.
- **T3 Code:** the items are declared as data, the adapter's interface is not. It is a code interface for use inside the server: T3 `packages/provider-core/src/server/ProviderAdapter.ts:903` "readonly events: Stream.Stream<ProviderAdapterEvent, ProviderAdapterError>;" sits beside functions handed back and forth in memory, `:905` "readonly onTurnItemDelivered?: (item: OrchestrationV2TurnItem) => void;" and a filter function passed into `:907` "readonly subscribeEvents?: (". The item shapes come from the shared schema package (`ProviderAdapter.ts` imports `@t3tools/contracts/orchestrationV2`).
- **Orca:** the same split. Item shapes are declared with a schema library (Zod, `src/shared/agent-session/journal/agent-session-journal-schemas.ts:150`), the adapter is a TypeScript type with in-memory callbacks: `src/main/native-chat/agent-session-wire/providers/structured-agent-session-adapter.ts:154-155` "/** Persist process identity before handshake..." / "onSpawned?: (process: AgentSessionProcessIdentity) => Promise<void>".
- **Class:** neither, solved differently.
- **What forced it:** an earlier decision: ADR 0011 (Plugin code never runs inside the Host process).
- **Following the apps would be:** declare what a Harness reports as data, and let the adapter interface be ordinary code that only works inside the Host (inferred).

### [6b] Point 6: a Harness Conversation never changes folder

- **DM Bench:** once a harness's own conversation has started in a folder, DM Bench does not move it to another.
- **T3 Code:** does move conversations to other folders. The agent can move its thread into a new worktree (a second checkout of the same repository): `apps/server/src/mcp/toolkits/worktree/tools.ts:31-33` `const WorktreeHandoffTool = Tool.make("t3_worktree_handoff", {` ... "Move THIS thread to a new git worktree and branch. ... The next turn resumes the task there automatically." The user can also move it to another project: `docs/user/thread-sidebar.md:33` (user doc): "The thread keeps its conversation and link. The next message runs in the destination project folder." For Pi it copies the harness's conversation file into the new folder (`packages/provider-pi/src/server/adapter.ts:3297` "// CLI --fork uses Pi's own session format and sets the destination cwd."). That Claude Code really reopens the same conversation in the new folder was not traced end to end and not run.
- **Orca:** keeps a chat in its place. `src/shared/agent-session/lifecycle/agent-session-record.ts:20` (code): "/** Identity pins location, provider and account home independently of terminal tabs; ...". One exception in its history screen: `docs/site/content/docs/agents/session-history.mdx:52` (user doc): "Claude must resume in its original workspace; Codex can resume in another workspace".
- **Class:** Orca only. T3 Code lets a thread change folder. Orca holds it for chats and lets an old Codex conversation be picked up elsewhere.
- **What forced it:** nothing recorded. The resolution states it as part of what is kept open: "a Harness Conversation never changes folder."
- **Following the apps would be:** the apps differ; what they share is that the folder is stored per conversation and Claude's conversation is tied to the folder it was filed under (inferred).

### [12b] Point 12: every message records its sender

- **DM Bench:** each message says who sent it and through which Client, so a later role system has the history.
- **T3 Code:** records the kind of sender and the kind of client, not the device or person. `packages/contracts/src/orchestrationV2.ts:104` `export const OrchestrationV2Actor = Schema.Literals(["user", "agent", "system"]);` with a source of "web", "mobile", "mcp", "provider" or "server" (`:107-113`) on every message (`:1771` "...OrchestrationV2CreationFields,"), and the sending thread where there is one (`:1775` "senderThreadId: Schema.optional(ThreadId),").
- **Orca:** records the sender down to the device. `src/shared/agent-session/journal/agent-session-journal-types.ts:88-89` "/** Where a sent message was typed, from its transport; host-written like `from`. */" / "typedBy?: AgentJournalTypedBy", which is the host's own window, a paired device with its id and the account name it claims, or an agent's command line (`src/shared/agent-session/journal/agent-journal-typed-by.ts:1-16`). Messages from another agent carry that agent in `from` (`agent-session-journal-types.ts:85-87`).
- **Class:** Orca only, if "sender" means which device or person, which is what organisations would need. If it only means "person or agent", it is `both`.
- **What forced it:** an earlier decision: point 6 of "Who owns the session record" ("Every message records who sent it ... and through what").
- **Following the apps would be:** every message records at least whether a person or an agent sent it and from what kind of client; Orca also records which device (inferred).

### [20] Point 20: without Tailscale, the Host's own Pairing still holds on any route (ADR 0014)

Tailscale is a private network between one's own devices. Pairing is how a device gets access to the Host.

- **DM Bench:** whatever network path a device takes, only the Host itself grants it access.
- **T3 Code:** direct pairing is the server's own, but its hosted route (T3 Connect) lets a cloud account vouch for a device. `docs/internals/06_t3-connect.md:18` (design note): "For a linked user, the relay asks the environment to mint a one-time bootstrap credential bound to the client's DPoP key." (A DPoP key is a key that ties a sign-in to one device.) The note calls the relay "a trusted broker" (`:16`) and says an optional device approval moves that trust back to keys the host has approved (`:68-72`).
- **Orca:** the Host's own device token is what is checked, also over its relay: `docs/site/content/docs/mobile.mdx:59` (user doc) "The pairing exchange establishes a device token for that phone", checked per request at `src/main/runtime/rpc/server/runtime-rpc-websocket-dispatch.ts:153-154`. Using the relay needs an Orca sign-in (`mobile.mdx:58`).
- **Class:** Orca only. T3 Code's direct route does it too; its hosted route adds a second way in, through the cloud account.
- **What forced it:** an earlier decision: ADR 0014 (the Host does its own Pairing).
- **Following the apps would be:** the apps differ; both have the host's own pairing, and T3 Code also lets its cloud service get a device in (inferred).

### [2a] Point 2: the list of Session Item kinds is open, and a kind the Client does not know shows in a plain fallback form

- **DM Bench:** new kinds can be added, and a phone or window that does not know one still shows it plainly (first fixed as point 23 of "What a module is").
- **T3 Code:** an unknown item kind is dropped from the list, not shown. T3 `packages/contracts/src/baseSchemas.ts:285-286` (code): "decode: (values) =>" / "values.filter((value) => !isUnknownUnionMember(value)) as ReadonlyArray<". It is applied to turn items at `packages/contracts/src/orchestrationV2.ts:2522` "knownRowsFirst(union, ForwardCompatibleUnionArray(union.members, "type"))".
- **Orca:** an unknown kind is kept in storage and shown to nobody. Orca `src/shared/agent-session/journal/agent-session-journal-schemas.ts:247` (code): "/** Every body kind this build knows; a body of another kind is kept as-is and drawn by nobody. */". The screen projection: `src/shared/agent-session/view/structured-agent-session-item-blocks.ts:117` "// Turn records are timing only; unknown newer-host kinds must not become text."
- **Class:** neither, solved differently. Both expect unknown kinds from a newer host; T3 Code drops them, Orca keeps and hides them.
- **What forced it:** an earlier decision: point 23 of "What a module is and what keeps modules apart".
- **Following the apps would be:** an old Client ignores a kind it does not know and shows nothing for it (inferred).

### [7b] Point 7: the fallback is a simpler editor on the phone, as Orca has

- **DM Bench:** if neither library works on the phone, the phone gets a plain editor.
- **T3 Code:** has no code editor on the phone at all (see 7a).
- **Orca:** does exactly this: `mobile/src/files/preview/MobileFilePreviewEditableSource.tsx:49` "<TextInput" for code files.
- **Class:** Orca only. T3 Code offers reading only.
- **What forced it:** nothing recorded. The reason in the record is Orca's example: "a simpler editor on the phone, as Orca has". The resolution also says the question put to Daniel wrongly claimed both apps took this fallback.
- **Following the apps would be:** the apps differ; in common is that neither puts a desktop-grade editor on the phone (inferred).

### [23e] Point 23: a Harness Adapter is handed a folder, never a Project

- **DM Bench:** the adapter learns only which folder to work in, not which Project it belongs to.
- **T3 Code:** passes a folder and also the whole thread record, project included. The turn input has `packages/provider-core/src/server/ProviderAdapter.ts:670` "readonly appThread: OrchestrationV2AppThread;", and the Codex adapter reads the project from it: `apps/server/src/orchestration-v2/Adapters/CodexAdapter.ts:7781` "projectId: context.input.appThread.projectId,".
- **Orca:** passes its session record, which names the workspace (repository and folder), and the adapter asks for the folder from it: `src/main/claude/structured/launch/claude-structured-launch-resolution.ts:123` "const { record } = basis" and `:147` "const cwd = await basis.launchDirectory()".
- **Class:** neither, solved differently.
- **What forced it:** an earlier decision: point 6 of this ticket (a Session stores its Working Folder).
- **Following the apps would be:** let the adapter see the session record and find the folder through it (inferred).

### [23d] Point 23: the Host never imports Electron, one line in the import rules

- **DM Bench:** an automated code check fails if Host code uses Electron.
- **T3 Code:** its server does not use Electron, because the server is its own package that does not depend on it (`apps/server/package.json` has no "electron" entry; no `from "electron"` in `apps/server/src`, both searched). I found no import rule that names Electron (the list at `vite.config.ts:48` and the server override were read in part).
- **Orca:** has exactly such a rule for its runtime and backend folders: `.oxlintrc.json:433-434` `"group": ["electron", "electron/*"],` / "The runtime reaches windows, renderers and dialogs through RuntimeDesktopSurface; only the desktop shell imports Electron." Its wider host process does use Electron elsewhere (inferred: the rule is limited to those folders).
- **Class:** Orca only for the rule. The outcome (server code free of Electron) holds in T3 Code too.
- **What forced it:** an earlier decision: ADR 0005 (the Host is its own program).
- **Following the apps would be:** keep Electron out of host code; T3 Code does it by package layout, Orca by a lint rule (inferred).

### [23b] Point 23: the Harness Contract is declared with Effect's Schema (a rule in the spec, no test)

Effect is a TypeScript library; its Schema describes the shape of data so it can be checked and sent.

- **DM Bench:** the contract's message shapes are written with Effect Schema.
- **T3 Code:** does this for the items adapters report: `packages/contracts/src/orchestrationV2.ts:104` "export const OrchestrationV2Actor = Schema.Literals(["user", "agent", "system"]);" is one such declaration, and the adapter file imports those items (`packages/provider-core/src/server/ProviderAdapter.ts`, import from `@t3tools/contracts/orchestrationV2`).
- **Orca:** uses a different schema library, Zod: `src/shared/agent-session/journal/agent-session-journal-schemas.ts:150` "const KnownItemBody = z.discriminatedUnion('kind', [".
- **Class:** T3 Code only.
- **What forced it:** an earlier decision: ADR 0006 (the Host is written with Effect).
- **Following the apps would be:** the apps differ in library; in common is that item shapes are declared as checkable schemas (inferred).

### [23a] Point 23: vertical slice 1 checks that usage is stored as Claude Code reports it, per Model

- **DM Bench:** one check, inside a test that exists anyway, that the figures are kept per Model.
- **T3 Code:** tests the opposite shape, figures added together: `apps/server/src/provider/TurnTokenUsage.test.ts:155` "expect(claudeLedgerDelta(ledger(10), ledger(25))).toEqual({ inputTokens: 0, outputTokens: 15 });" (the result has no Model in it).
- **Orca:** keeps no spending per Model per Turn in its chat record (see 4a), so there is no such check to compare.
- **Class:** neither, solved differently.
- **What forced it:** an earlier decision: point 4 of this ticket.
- **Following the apps would be:** test whatever summed or derived figures are kept, not per-Model figures per Turn (inferred).

## 3. Follows both apps

In the order of the record.

### [3b] Point 3: vertical slice 1 still calls the Claude Code Harness Adapter inside the Host

- **Class:** both.
- **T3 Code:** the Claude adapter is server code that imports Anthropic's SDK: `apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:96` "} from "@anthropic-ai/claude-agent-sdk";".
- **Orca:** the Claude adapter is main-process code that loads the SDK in place: `src/main/claude/claude-agent-sdk-loader.ts:5` "() => import('@anthropic-ai/claude-agent-sdk')".

### [5a] Point 5: the access check covers every channel on the Host's port, so a channel for a live picture can be added beside the connection

- **Class:** both (both check access on the channel that carries their built-in browser's picture; T3 Code uses a second channel, Orca the same one).
- **T3 Code:** `apps/server/src/preview/ServerBrowserStream.ts:102` "const session = yield* authenticateMediaRequest(AuthOrchestrationReadScope);" on its own route `:31` `const PREVIEW_STREAM_ROUTE_PREFIX = "/api/preview-stream";`.
- **Orca:** every request on the WebSocket is checked, `src/main/runtime/rpc/server/runtime-rpc-websocket-dispatch.ts:152-156` "const device = authenticatedSocket" ... ": this.deviceRegistry?.validateToken(token ?? '')", and the picture is one of those methods (`src/main/runtime/rpc/server/runtime-rpc-mobile-method-routing.ts:107` "'browser.screencast',").

### [6a] Point 6: a Session stores its Working Folder, which is always the Project's folder for now

- **Class:** both.
- **T3 Code:** a thread stores it, empty meaning the project's own folder: `packages/contracts/src/orchestrationV2.ts:623` "worktreePath: Schema.NullOr(NonBlankString),".
- **Orca:** a session record stores its location: `src/shared/agent-session/lifecycle/agent-session-record.ts:131` "location: AgentSessionExecutionLocation".

### [6c] Point 6: a Git worktree for each Session was added to the vision, for a later vertical slice

A worktree is a second checkout of the same repository in its own folder, so two agents do not edit the same files.

- **Class:** both.
- **T3 Code:** `docs/user/thread-sidebar.md:3` "Choose **New worktree** when a task needs its own Git branch and working directory".
- **Orca:** `docs/site/content/docs/model/worktrees.mdx:8` "every task gets its own on-disk copy of the repo via `git worktree`." (Orca gives one to every task by default.)

### [8b] Point 8: both doors, an MCP server and a command line, fit, and each would reach the same Host functions through the same access check

- **Class:** both, for the rule that any bot door ends in the same Host functions behind a check. The apps differ in which doors they have; DM Bench has not chosen one.
- **T3 Code:** has both, and the command line goes through the MCP server: `apps/server/src/cli/thread.ts:316` `endpoint: new URL("/mcp", origin).href,`.
- **Orca:** has a command line and no MCP server of its own; the command line calls the same methods as the clients: `docs/ARCHITECTURE.md:38` (design note) "cli -- Unix socket / named pipe --> main".

### [12a] Point 12: organisations and roles fit later because every request is checked

- **Class:** both.
- **T3 Code:** every remote procedure needs a right: `apps/server/src/auth/RpcAuthorization.ts:284` "const requiredScope = RPC_REQUIRED_SCOPES[method as WsRpcMethod];".
- **Orca:** `src/main/runtime/rpc/server/runtime-rpc-websocket-dispatch.ts:155-156` "if (!device) {" / "reply(JSON.stringify(this.buildError(request.id, 'unauthorized', 'Invalid device token')))".

### [13b] Point 13: the board's Host half does the sync

- **Class:** both.
- **T3 Code:** tracker work is a server service: `apps/server/src/issue/IssueService.ts:207` "export class IssueService extends Context.Service<".
- **Orca:** tracker writes are host code: `src/main/github/project-view/project-field-mutations.ts:73` "updateProjectV2ItemFieldValue(input: {".

### [15a] Point 15: MCP servers are added once and supplied when a Harness Conversation starts, translated inside each Harness Adapter

- **Class:** both.
- **T3 Code:** hands the user's servers to each new session from its own list, inside the adapter: `apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:3248` "...claudeUserMcpServers(tools.servers)," (two agents, Muse and Pi, do not get them yet, `docs/user/tools.md:113-114`, user doc).
- **Orca:** `docs/site/content/docs/agents/mcp-servers.mdx:3` (user doc): "Add an MCP server once in Orca, sign in once, and every agent on that computer or server can use it." For Claude chats they go in at start (`src/main/claude/structured/launch/claude-bot-session-options.ts:48` "? { mcpServers: await claudeServerConfigs(tools.servers), mcpServersDelivery }"); for a few agents that only read their own file, Orca writes them into that file after asking.

### [16] Point 16: one permission setting for all Harnesses, mapped inside each Harness Adapter onto that Harness's own modes

- **Class:** both.
- **T3 Code:** `apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:4308-4309` "case "full-access":" / "return "bypassPermissions";".
- **Orca:** `src/main/claude/structured/launch/claude-structured-permission-options.ts:24` "return mode === 'full-access' ? 'bypassPermissions' : CLAUDE_PERMISSION_MODES[mode]".

### [17b] Point 17: the code editor is a shared library (ADR 0010), so the diff views can use it

- **Class:** both (each app uses one editor or diff library in both its file views and its diff views).
- **T3 Code:** `@pierre/diffs` in the file view (`apps/web/src/components/files/FilePreviewPanel.tsx:49` "} from "@pierre/diffs/edit";") and in the diff view (`apps/web/src/components/DiffPanel.tsx:4`).
- **Orca:** Monaco in both; the diff view: `src/renderer/src/components/editor/diff/monaco-view/DiffViewer.tsx:6` "import { DiffEditor, type DiffOnMount } from '@monaco-editor/react'".

### [18] Point 18: an imported session becomes a normal Session, read into the Session Record and continued from then on (point 10 of "Who owns the session record")

- **Class:** both (T3 Code brings in less: messages only).
- **T3 Code:** `docs/user/welcome-page.md:47` (user doc): "Keeps the first user prompt and the most recent visible user/assistant messages (up to 200 messages total), omitting tool activity and attachments." It stores the harness's own id so the conversation can go on (`apps/server/src/project/AgentSessionImporter.ts:425-427` "nativeThreadRef: {" ... "nativeId: nativeThreadId,").
- **Orca:** `src/main/native-chat/agent-session-wire/acquisition/structured-agent-session-adopted-import.ts:45` "const items = await readAdoptedTranscript(params, signal)" reads the old conversation into its own record when a chat adopts it.

### [19] Point 19: the installer uses Electron's usual tools

Electron is the framework that turns a web interface into a desktop app.

- **Class:** both.
- **T3 Code:** `apps/desktop/package.json:41` `"electron-builder": "26.16.1",` and `:27` `electron-updater`.
- **Orca:** `package.json:334-335` `"electron-builder": "26.15.3",` and `"electron-updater": "^6.8.12",`.

### [23c] Point 23: one test that a request over HTTP without access is refused

- **Class:** both.
- **T3 Code:** `apps/server/src/preview/ServerBrowserStream.test.ts:342-343` "{ authenticated: false, status: 401 }," ... "rejects unauthorized stream connections before attaching a viewer".
- **Orca:** `src/main/runtime/rpc/server/runtime-rpc-request-authorization.test.ts:70` "it('rejects requests with the wrong auth token', async () => {" (over its local socket, not HTTP).

## 4. No decision to compare

- [1c] Point 1: whether Harnesses get an MCP server or a command line is decided with the feature. It hands the choice to a later design.
- [2c] Point 2: whether generative UI is HTML in a sandboxed frame or data drawn by DM Bench's own components is designed later. It defers the choice.
- [4c] Point 4: usage from the terminal, outside DM Bench, is decided with telemetry. It defers the question.
- [5b] Point 5: how DM Bench gets the picture of a browser it did not start is left open. It is an open question carried to "Order of the vertical slices after the first".
- [8c] Point 8: whether a command line alone is enough is carried to "Order of the vertical slices after the first". It is left open for a later ticket.
- [25] Point 25: what keeps the vision safe is the ADRs, the order of the vertical slices and starting each later slice from VISION.md. It is about how Daniel and the agents plan and build DM Bench.

## 5. Corrections

Sentences in the record that the code contradicts or completes. Each was read, not run.

1. **ADR 0009 and point 26: React Native "as T3 Code has".** True today, but incomplete. T3 Code's design note `docs/internals/18_client-parity.md:9` says "**`apps/mobile-nitro`**, the Nitro UI client that will supersede `apps/mobile`." (also `AGENTS.md:119`). That client's `apps/mobile-nitro/README.md:4` says "React Native is not involved." and calls itself a trial (`:1`).

2. **Point 26 facts: "The shell holds a WebView (`mobile/src/mobile-web-shell/MobileWebShellScreen.tsx:93`, opened)".** The substance holds, the cited line does not show it: line 93 is a code comment. The screen draws "<OrcaMobileWebShellView" (`:405`), a native view that creates the web view: `mobile/modules/orca-mobile-web-shell/ios/MobileWebShellDocument.swift:251` "webView = WKWebView(frame: .zero, configuration: configuration)". The same citation stands in ADR 0009.

3. **Tests: "How Orca tests was not looked at."** It now is, in part. Orca uses stand-ins (entry 24a) and blocks real agent programs in unit tests unless a switch is set: `config/scripts/test-runtime/environment/vitest-real-agent-cli-guard.ts:8` "// orphan loop, so stand-ins shadow those names and fail the test that reached them." So Daniel's choice in point 24 was made without knowing how Orca does it.

4. **Point 15 facts: "Neither scout found hooks added once for every harness."** Orca has something close for Plugins: a Plugin declares a hook once and Orca runs it around agents in its terminals. `docs/reference/plugin-host-api.md:419` (design note): "Claude Code waits for the answer: return `{ deny }` to refuse the call ... Other agents only report the call, so their results are ignored."

5. **Permissions facts: "T3 Code's rule is 'Never emulate missing permission modes.'"** The rule is quoted correctly (`docs/internals/03_providers.md:47`), and T3 Code's code for ACP agents decides permission requests itself by mode: `packages/provider-acp/src/server/clientPolicy.ts:257` "function acpOperationDisposition(" returns "allow", "ask" or "deny"; with no sandbox rule given, `:287-299` allows everything outside "approval-required" and "auto-accept-edits".

6. **Usage facts: Orca "A session row holds one `model`".** True, and the daily totals are split by model: `src/main/claude-usage/types.ts:43-45` "export type ClaudeUsageDailyAggregate = {" ... "model: string | null".

7. **Point 6 facts, T3 Code.** They give the stored folder and say branch switches are blocked, and leave out that T3 Code lets a thread change folder, which point 6 decides against: `apps/server/src/mcp/toolkits/worktree/tools.ts:33` "Move THIS thread to a new git worktree and branch.", and `docs/user/thread-sidebar.md:33` "The next message runs in the destination project folder."

8. **Point 1 facts, Orca: "After starting workers, end your turn... The message is queued as a turn".** Holds for chats. An agent in an Orca terminal gets only a notice to run `check` (`src/main/runtime/orchestration/mailbox/formatting/message-formatting.ts:236`), and Orca also offers a blocking wait (`src/cli/specs/orchestration.ts:68` "--wait: block until a matching message arrives or --timeout-ms expires.").

9. **Point 20 facts: T3 Code's "relay Worker is not in the data path".** True and incomplete for Pairing: the same note says the relay is a trusted broker that gets the host to create an access credential for a linked user (`docs/internals/06_t3-connect.md:16,18`).

## 6. Not read, not found, unsure

**Nothing was run.** Every statement is from code, design notes or user docs in the two clones (T3 Code fa1b6d7f, Orca bcf5e20a). "user doc" and "design note" mark what was not confirmed in code.

**Resting on the earlier scout reports, not opened by me**

- That no board or other app view appears inside a chat (2b).
- That T3 Code's settings screens have no place for hooks (15c) and no editor for harness settings files (21).

**Absence claims that are not firm** (each rests on searches, not on reading everything)

- No module or Plugin adds its own Session Item kind through a public door (2b).
- No way in Orca to enter your own ACP command (3c).
- Neither app's phone shows Plugin screens (10b).
- No email bridge in either app (9).
- No today view (14); for T3 Code this rests on its list of web pages and sidebar labels, and I did not open its phone home screen.
- No GitLab board in Orca (13a).
- No harness settings editor (21).
- No T3 Code lint rule naming Electron (23d): I read only parts of `vite.config.ts`.
- No test in Orca that uses the real-Claude switch (24b). A text search of the clone found the switch only in the two guard files.

**Judgement calls**

- 1a: `T3 Code only` for the route (MCP list). It would be `both` if only "a running agent can call the app's own functions" counted.
- 1b: `neither` because of the word "never". It would be `both` if "new Turn by default" is what was meant.
- 5a: `both`, although the apps place the picture channel differently; the decision only says a second channel "can" be added.
- 8b: `both` for the rule (same functions, checked); on which doors exist, the apps differ and DM Bench has chosen none.
- 12b: `Orca only` if "sender" means which device or person, `both` if it means person or agent.
- 14 and 9: could be `neither, not in the apps` if judged as the exact feature (a today view, an email bridge).
- 23d: `Orca only` because the decision is the import rule itself; the outcome holds in both.
- 24b: `neither`; Orca has switches for real-agent test runs, which would make it closer to `Orca only` if tests using them exist.

**Assumptions**

- The split of points into several entries is mine.
- Where the record showed more than one reason for "What forced it", I picked the one most directly behind the decision.
- The ticket's Question section, its "Facts checked" list and "Left to other tickets" got no entries of their own: they are not numbered points of the resolution. No ADR belongs to this area; ADR 0009 is covered under point 26.

**Not read**

- Orca's relay server code, T3 Code's relay under `infra/`, the second phone app's screens beyond one file write, and most of the Plugin system of Orca beyond the parts cited.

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
- 9 done (neither, solved differently) — mail bridge as a Plugin that sends in as an outside sender
- 10a done (Orca only) — Plugin interface options: sandboxed frame in a Slot
- 10b done (neither, not in the apps) — Plugin interface options: web view in the Phone App
- 11 done (Orca only) — the Host holds which Plugins are on, so policy can sit there
- 12a done (both) — every request is checked (organisations and roles)
- 12b done (Orca only) — every message records its sender
- 13a done (Orca only) — Kanban board built as a Module
- 13b done (both) — the Module's Host half does the GitHub/GitLab sync
- 14 done (neither, solved differently) — today view as a Module with a view
- 15a done (both) — MCP servers added once, supplied at conversation start, translated in each adapter
- 15b done (neither, solved differently) — skills added once, same route
- 15c done (neither, solved differently) — hooks added once, same route
- 16 done (both) — one permission setting mapped inside each adapter
- 17a done (T3 Code only) — files and Git go through the connection
- 17b done (both) — the editor is a shared library
- 18 done (both) — importing older sessions
- 19 done (both) — installer with Electron's usual tools
- 20 done (Orca only) — without Tailscale the Host's own Pairing holds on any route
- 21 done (neither, not in the apps) — Harness settings files read and written by the adapter through a Capability
- 22 done (Orca only) — Plugin store is only finding and fetching; install into a running DM Bench
- 23a done (neither, solved differently) — slice 1: check that usage is stored per Model
- 23b done (T3 Code only) — slice 1: Harness Contract declared with Effect Schema
- 23c done (both) — slice 1: test that HTTP without access is refused
- 23d done (Orca only) — slice 1: import rule, Host never imports Electron
- 23e done (neither, solved differently) — slice 1: adapter is handed a folder, never a Project
- 24a done (neither, solved differently) — no fake Harness Adapter
- 24b done (neither, solved differently) — Harness tests run the real Claude Code on the subscription, on the Mac only
- 25 done (no decision to compare) — what keeps the vision safe
- 26 done (T3 Code only) — Phone App in React Native, Daniel keeps it
