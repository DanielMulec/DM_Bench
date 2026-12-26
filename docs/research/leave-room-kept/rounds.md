# Draft: 14 questions on the leave-room verdicts that follow neither app

For [Which leave-room verdicts that follow neither app are kept](https://github.com/DanielMulec/DM_Bench/issues/33), 26 December 2026. A draft that has not been checked: every statement about T3 Code and Orca is taken from the research (`research-leave-room.md` in this folder, part 2) and was read in the clones, not run. Paths are relative to `references/t3code` and `references/orca`.

The list has 17 entries. Three are answered elsewhere and are not asked: 2a (a Client leaves out a Session Item of a kind it does not know), 24a and 24b (tests). The other 14 are the questions below.

Daniel's rule for a proposal: what both apps do; where they differ, what one does or what the two share; only where `VISION.md` asks for something neither app has is the design free.

Each question ends with "Sources" (the lines the comparison rests on) and "Thin" (what the research was unsure of or did not look at, for the check).

---

## Q1 - Each Turn's usage is saved per Model, not added together (entry 4a)

Today's record: a Turn keeps one set of token figures for each Model that worked in it, as the Harness reports them, never added together. That the tokens of a Turn are saved on the Turn at all was decided on 25 December (as T3 Code does; Orca saves none). The recorded reason for "per Model": `VISION.md`, lines 98 to 102: "Tokens per coding agent / Tokens per LLM / Tokens per chat session / Tokens per project / And all of that mixed and matched".

- T3 Code: saves a turn's tokens on the turn, added together: the main agent's totals, a list of the model names, and one lump for everything else, such as subagents and compaction. For Claude Code it receives figures per model and adds them up. Its Usage screen is built from each harness's own history files and has no figures per thread or per project.
- Orca: saves no tokens per turn in its chat record, only how full the context is. Its statistics are worked out from the harness's own files, where a session has one model; daily totals are split by model.

Proposal: Keep. The vision asks for tokens per Model, per Session and per Project "mixed and matched". Neither app can say how much each Model used inside one session that used several. Figures that are saved added together cannot be taken apart later.

Sources: T3 Code `packages/contracts/src/providerRuntime.ts:58`, `:65`, `:69`; `apps/server/src/provider/ClaudeTurnTokenUsage.ts:125-126`; `docs/user/usage.md:13`; `packages/contracts/src/usage.ts` (no "thread", no "project"). Orca `src/shared/agent-session/conversation-context/agent-session-context-usage.ts:1`; `src/main/claude-usage/types.ts:29`, `:43-46`.

Thin: which breakdowns each app's usage screen really offers (per harness, per model, per session or thread, per project or repository, per day), and whether any of them shows several models inside one session. Whether a comment or document says why T3 Code adds the per-model figures up.

## Q2 - The Session Record is the only source of usage figures (entry 4b)

Today's record: usage screens are built only from what DM Bench saved itself. The recorded reason is ADR 0004 (everything DM Bench shows of a Session comes from the Session Record).

- T3 Code: builds its Usage screen by reading each harness's own history files on the server, only for harnesses the user has turned on and allowed. That also counts use in a terminal.
- Orca: the same source: the host reads the harnesses' own conversation files and computes usage from them; clients only read the result.

Proposal: As both: "only" is dropped. The usage screens may read each Harness's own history files on the Host, with the user's permission as in T3 Code, and so count use in a terminal too. What DM Bench saved on its own Turns (Q1) serves what the vision asks beyond that: figures per Session and per Project. The screens are designed with telemetry, and vertical slice 1 is unchanged. This also answers a question the order ticket still carries, whether use in a terminal is counted: yes, as in both apps.

Sources: T3 Code `docs/user/usage.md:13`; `apps/server/src/usage/UsageService.ts:120-121`; `apps/server/src/provider/Drivers/claudeUsage.ts:153`. Orca `src/main/runtime/rpc/methods/host-management/usage-analytics.ts:5`; `src/main/claude-usage/store.ts:87`, `:99`.

Thin: whether each app keeps what it has read (so that usage older than the harness's own files stays visible; Claude Code deletes its conversation files after 30 days by default), whether Orca asks any permission, whether either app also uses figures it saved itself for a usage screen, and whether either can tell use through the app from use in a terminal.

## Q3 - Vertical slice 1 checks that usage is saved per Model (entry 23a)

Arises only if Q1 is kept. Today's record: one check, inside a test that exists anyway, that the figures are kept per Model.

- T3 Code: tests the shape it saves, which is the added-up one.
- Orca: saves no tokens per turn, so there is nothing of this kind to test.

Proposal: Keep, if Q1 is kept: one check inside a test that exists anyway.

Sources: T3 Code `apps/server/src/provider/TurnTokenUsage.test.ts:155`. Orca: see Q1.

Thin: nothing beyond Q1.

## Q4 - The whole Harness Contract is declared as data that could cross to another process (entry 3a)

Today's record: the Harness Contract's operations and Session Items are message shapes and streams only, with nothing in it that could not be sent to another process, so that a Harness Adapter could one day run outside the Host. The recorded reason is ADR 0011: a Plugin's code never runs inside the Host, so a Plugin that brings a Harness would need it.

- T3 Code: what a harness reports is declared as data in a shared schema package. The adapter's own interface is ordinary code for inside the server: a stream of events next to functions handed over in memory. It has no plugins; a harness the user adds comes by configuration, as an agent that speaks ACP.
- Orca: the same split: the shapes of the items are declared with a schema library, and the adapter is a TypeScript type with functions handed over in memory. Harnesses from a plugin are planned as data ("how to launch them and read their status"), and the format is not defined yet.

Proposal: As both: what a Harness reports (Session Items, Capabilities, Harness Options, Slash Commands) is declared as data with Effect's Schema, and the Harness Adapter's operations are ordinary code inside the Host that need not be able to cross to another process. A Harness that someone adds later comes through ACP by configuration, as in T3 Code, which the record already names as the cheapest route. Given up: a Plugin whose own code is a Harness Adapter would need a bridge written for it when that day comes. This changes point 3 of the leave-room ticket and narrows one rule for vertical slice 1 ("every operation and every Session Item" becomes "every Session Item and every declared list").

Sources: T3 Code `packages/provider-core/src/server/ProviderAdapter.ts:903`, `:905`, `:907`; `docs/user/providers-acp.md:3`; `CONTRIBUTING.md:28`. Orca `src/shared/agent-session/journal/agent-session-journal-schemas.ts:150`; `src/main/native-chat/agent-session-wire/providers/structured-agent-session-adapter.ts:154-155`; `docs/reference/plugin-manifest.md:50`, `:283`.

Thin: whether either app runs any adapter, or a part of one, in another process over a declared protocol of its own (Orca's folder is called `agent-session-wire`, and Orca has a runtime on other machines and a relay; T3 Code's ACP part), and whether a comment or document says why the adapter interface is in-process code. Whether the in-memory functions cited are the rule or the exception in each interface.

## Q5 - A Harness Adapter is handed a folder, never a Project (entry 23e)

Today's record: the adapter learns only which folder to work in, not which Project the Session belongs to. The recorded reason: a Session stores its Working Folder, so a Git worktree for each Session fits later.

- T3 Code: hands the adapter a folder and also the whole thread record, project included. Its Codex adapter reads the project from it.
- Orca: hands the adapter its session record, which names the workspace (repository and folder), and the adapter asks that record for the folder to start in.

Proposal: What both share: the Harness Adapter is handed the Session's Working Folder and works in no other folder. It may also be handed the Session's record, which names its Project, as both apps hand theirs. It stays wording in the spec with no test.

Sources: T3 Code `packages/provider-core/src/server/ProviderAdapter.ts:670`; `apps/server/src/orchestration-v2/Adapters/CodexAdapter.ts:7781`. Orca `src/main/claude/structured/launch/claude-structured-launch-resolution.ts:123`, `:147`.

Thin: what the adapters use the project for, and whether an adapter in either app ever works out the folder from the project itself instead of taking the folder stored for the thread or session.

## Q6 - The answer of a Session that another Session started never arrives as a tool call that blocks (entry 1b)

Today's record: the answer of a child Session always comes back as a new Turn of the parent. No reason is recorded.

- T3 Code: a new turn is the default. The asking agent can also choose to wait inside the call, 45 seconds at most; a wait that runs out does not stop the child, and a question or an approval ends the wait.
- Orca: the same shape. By default Orca wakes the asking chat with a queued turn ("After starting workers, end your turn"). Its command line also has `--wait`, which blocks until a message arrives or a time limit runs out, up to 30 minutes for `ask --wait`.

Proposal: As both: the answer arrives as a new Turn by default, and the asking agent may also choose to wait inside the call for a limited time; a wait that runs out does not stop the child. Nothing of this is in vertical slice 1. This changes point 1 of the leave-room ticket.

Sources: T3 Code `packages/contracts/src/orchestratorMcp.ts:213`, `:217`; `apps/server/src/mcp/OrchestratorMcpService.ts:3596-3598`; `apps/server/src/mcp/threadAccess.ts:393-395`. Orca `docs/site/content/docs/cli/orchestration.mdx:64`; `src/main/runtime/orchestration/mailbox/structured-pointer/structured-mailbox-pointer-host.ts:284`; `src/cli/specs/orchestration.ts:68`, `:247`.

Thin: whether Orca's `--wait` is offered to an agent inside a chat or only to one in a terminal, and what each app does with a child's answer that arrives while the parent is in the middle of a turn.

## Q7 - A skill added once is supplied when a Harness Conversation starts (entry 15b)

Today's record: a skill is added once in DM Bench and handed to each Harness when a Harness Conversation starts, translated inside each Harness Adapter; the harnesses' own skill folders are not written. The recorded reason: `VISION.md`, line 29: "users only need to add things like MCP skills, hooks, whatever, only once through our app". A probe on 24 December showed that Claude Code, Codex, Antigravity and Pi each take a skill for one conversation without their own folders being changed.

- T3 Code: cannot add a skill. It can hide skills, and only for Claude, Codex and OpenCode.
- Orca: adds a skill once by copying it into each detected agent's own skill folder and into the shared `.agents/skills` folder, and shows the target folders first.

Proposal: As Orca: a skill added once in DM Bench is copied into each Harness's own skill folder and the shared `.agents/skills` folder, with the folders shown before the write. That fits ADR 0016, under which DM Bench writes a harness's skill files only when the user's action names the write. The skill then works in a terminal too. Given up: a skill that exists only in DM Bench's Sessions and leaves no files behind; taking it out again means deleting files DM Bench wrote. "Keep" keeps the supply at the start. Not in vertical slice 1.

Sources: T3 Code `docs/user/tools.md:118-119`. Orca `docs/site/content/docs/cli/skills.mdx:78`, `:85`. The probe: `research-harness-extension-points.md` in this folder, lines 8 and 115.

Thin: how Orca removes or updates a skill it installed and whether it keeps track of what it wrote; how Orca gives its agents its own `orca` skills (copied into folders, or supplied when a chat starts); how T3 Code applies its hidden-skills list (at the start of a harness conversation, inside each adapter, or by writing files).

## Q8 - In the Phone App a Plugin's interface is a web view (entry 10b)

Today's record: the phone shows a Plugin's screen too, as a web page inside the Phone App. The recorded reason: a Plugin's interface part fills the same Slots as a Module.

- T3 Code: has no plugins. Its phone app uses web views for pages an agent made, and for nothing a plugin brings.
- Orca: plugin panels show in the desktop window, each in a sandboxed frame. None reaches the phone: the phone's list of allowed methods has no plugin method, and no phone screen draws a plugin panel.

Proposal: As Orca: a Plugin's interface shows in the Window and in a browser, not in the Phone App. Whether the Phone App ever shows one is decided with the Plugin contract, which is outside this map. Nothing is built either way. This changes point 10 of the leave-room ticket. "Keep" keeps the web view on the phone.

Sources: T3 Code `CONTRIBUTING.md:28`; `apps/mobile/src/features/threads/HtmlRenderWebView.tsx:147`. Orca `docs/reference/plugin-isolated-frames.md:8`; `src/main/runtime/rpc/server/runtime-rpc-mobile-method-allowlist.ts`; `mobile/src/transport/rpc/rpc-operation-compile-fence.ts:116`.

Thin: Orca's phone shows its session and files screens as a web page the desktop delivers. Whether a plugin panel can appear inside that page, whether Orca's browser client shows plugin panels, and whether a document says the phone is left out on purpose.

## Q9 - Hooks added once for every Harness (entry 15c)

Today's record: a hook is added once in DM Bench and handed to each Harness when a Harness Conversation starts, translated inside each Harness Adapter. The recorded reason: `VISION.md`, line 29, as in Q7. The probe of 24 December showed that all four harnesses take hooks for one conversation.

- T3 Code: has no place to add hooks.
- Orca: has no way to add a harness's hook once. A plugin can declare a hook of Orca's own once, and Orca runs it around agents in its terminals: Claude Code waits for the answer, other agents only report the call. Chats are not named there.

Proposal: Keep. The vision asks for hooks added once, and neither app has that, so the design is free: supplied when a Harness Conversation starts, translated inside each Harness Adapter. Not in vertical slice 1.

Sources: T3 Code `packages/contracts/src/settings.ts` (searched for "hook"). Orca `docs/reference/plugin-host-api.md:419`.

Thin: whether either app writes hooks of its own into a harness's settings or passes hooks when it starts a harness (for status, permissions or checkpoints), and whether either lets the user manage a harness's hooks anywhere.

## Q10 - A Harness's own settings are read and written by its Harness Adapter (entry 21)

Today's record: DM Bench gets views and editors for each Harness's own settings. The Harness Adapter reads and writes its Harness's settings files, as an operation it declares through a Capability. You kept the editors on 25 December on `VISION.md`, line 132: "I want to be able to modify all settings, skills, MCPs etc. inside the coding agents". ADR 0016 says such a write happens only when the user's action names it. What is asked here is the route.

- T3 Code: has no editor for a harness's settings files. For MCP servers it copies a server into its own list and "never changes those files".
- Orca: has no such editor either. It writes a harness's files for particular jobs: "Move to Orca" takes an MCP server out of the agents' settings and keeps a backup of each file it edits.

Proposal: Keep. The vision asks for something neither app has, so the design is free. The route follows from a rule you kept on 25 December, that no code outside a Harness Adapter checks which harness is running: only the Harness Adapter knows its Harness's files.

Sources: T3 Code `docs/user/tools.md:16-17`. Orca `docs/site/content/docs/agents/mcp-servers.mdx:55`.

Thin: both absences rest on searches and an earlier scout. Whether either app has a screen that shows or edits any part of a harness's own setup (settings, memory files, permission rules, hooks, plugins), and where the code that touches a harness's files sits in each app: inside that harness's adapter or in central code.

## Q11 - A mail bridge arrives as a Plugin (entry 9)

Today's record: email reaches a Session through a Plugin the user installs, whose program sends into a Session as an outside sender. The recorded reason: `VISION.md`, lines 122 to 124: "One such plugin I imagine: A mail bridge ... safely restricted so only I as the user paired with the e-mail bench can actually trigger it."

- T3 Code: has no email bridge and no plugins. Outside programs reach it through its MCP server, with an access the user approved, and through webhooks that start workflows.
- Orca: has built-in connectors, no plugin: Telegram, Slack, Discord, iMessage and others send into a bot's chats, and new Google mail can start an automation. By default only the bot's owner may ask. Its plugin interface has no method that sends into a chat.

Proposal: Keep. The vision names the mail bridge as a Plugin, and neither app has one. The functions it calls are designed with the Plugin contract, outside this map.

Sources: T3 Code `docs/user/workflows.md:88`; `CONTRIBUTING.md:23`, `:28`. Orca `docs/site/content/docs/bots/connectors.mdx:39`, `:70`; `docs/reference/plugin-host-api.md:13-56`.

Thin: "no email bridge in either app" rests on searches. Whether Orca's plugin interface can start or message a chat by another route than the two the research names (typing into a terminal, launching or resuming an agent).

## Q12 - A Module adds its own kinds of Session Item through the Core (entry 2b)

Today's record: generative UI, and a view such as the Kanban board shown inside a Session, come from a Module that adds Session Items through the Core; a Slot for who draws a kind is added when the first Module needs it. The recorded reason: the Module rules of ADR 0010, which you kept on 25 December on `VISION.md`, line 39. Line 47 asks that a separate view such as the board "should be able to be launched inside the chat stream as well".

- T3 Code: all kinds of item are in one central list, and the web app draws them from one central place. No part adds a kind of its own. A page an agent made arrives through a tool call and is drawn in a sandboxed frame. No board or other view of the app shows inside a chat.
- Orca: the same: one central list. Its bots feature keeps its kinds in a file of its own, which the central list pulls in when the app is built. A page an agent made is named in a line of the reply and drawn in a sandboxed frame. No board inside a chat.

Proposal: Keep. It follows from the Module rules you kept, and a view launched inside the chat is something the vision asks for and neither app has. Whether generative UI is HTML in a sandboxed frame, as in both apps, or data drawn by DM Bench's own components stays with the design of that feature. Vertical slice 1 builds nothing for it.

Sources: T3 Code `packages/contracts/src/orchestrationV2.ts:2240`; `apps/web/src/session-logic.ts:359`; `apps/web/src/components/files/BrowserDocumentFrame.tsx:547-548`. Orca `src/shared/agent-session/journal/agent-session-journal-schemas.ts:244`; `src/shared/native-chat/visuals/native-chat-visual-directive.ts:1`; `src/renderer/src/components/native-chat/media/visuals/NativeChatVisualFrame.tsx:209-210`.

Thin: "no part adds a kind through a public door" and "no board or app view inside a chat" rest on searches and an earlier scout. Whether T3 Code's MCP Apps or Orca's plugins let something outside the central list put an entry of its own kind into a chat.

## Q13 - A today view is a Module with a view (entry 14)

Today's record: a screen of its own that shows the date, the Projects last worked on, where Daniel left off, what needs him and what is running, built as a Module. The recorded reason: `VISION.md`, line 49: "a today view that shows the current date, that shows the projects that I've been active on last, where I left off".

- T3 Code: has no today page. What needs the user shows as labels on the threads in the sidebar ("Needs you", "Working").
- Orca: has no today view. Its phone's home screen has "Needs you" and "Working" sections, and its desktop has an experimental Activity inbox.

Proposal: Keep. The vision asks for it and neither app has it. It is a Module because every built-in part is one, as you kept on 25 December.

Sources: T3 Code `apps/web/src/components/Sidebar.logic.ts:1279`, `:1316`; `apps/web/src/routes/`. Orca `mobile/src/home/MobileHomeFeedAgents.tsx:138`, `:165`; `docs/site/content/docs/activity.mdx:14`.

Thin: T3 Code's phone home screen was not opened. Whether either app has a start, home or overview screen that shows recent projects or where the user left off.

## Q14 - A real code editor on the phone (entry 7a)

Today's record: the code editor on the phone is meant to be Monaco or CodeMirror 6 in a web view, chosen after a probe of both on the Pixel 6; the fallback is a plain editor, as Orca has. The recorded reason: `VISION.md`, line 35: "a code editor available that is equal to the power of the one in VS Code, made it be from Monaco or because of ThinkingMobile, made it be CodeMirror6".

- T3 Code: its phone app has no code editor; files are for reading.
- Orca: its phone edits code in a plain text field. Monaco is in its desktop app only.

Proposal: Keep. The vision asks for it and neither phone app has it. The probe on the Pixel 6 comes before the editor's vertical slice is designed, and the fallback stays Orca's plain text field.

Sources: T3 Code `apps/mobile/src/features/threads/ProposedPlanCard.tsx:30`; no `package.json` under `apps/` names Monaco or CodeMirror. Orca `mobile/src/files/preview/MobileFilePreviewEditableSource.tsx:49`; `package.json:358`; `mobile/package.json`.

Thin: whether T3 Code's second phone app (`apps/mobile-nitro`) or its web app on a phone browser edits code, and with what.
