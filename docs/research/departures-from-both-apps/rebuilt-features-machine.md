# Rebuilt Claude Code features, and what a Harness may change on your machine

T3 Code clone: `references/t3code`. Orca clone: `references/orca`. Everything about the two apps is read in their code or their notes. Nothing was run.

## 1. Count

- both: 28
- T3 Code only: 6
- Orca only: 7
- mix: 0
- neither, solved differently: 15
- neither, not in the apps: 10
- no decision to compare: 2

68 entries, of which 38 are departures. They cover ADR 0015, all 20 points of issue 18 and all 14 points of issue 19; a point with several decisions has several entries.

Words used below: a **hook** is a script the Harness runs at set moments. **MCP** is the standard for plugging tool servers into a Harness. **ACP** is a standard protocol some Harnesses are driven through (Antigravity is one). The **SDK** is Anthropic's program library for driving Claude Code. A **sandbox** limits what a command may touch. "Read in code" means nothing was run.

## 2. The departures

Ordered by how much of DM Bench would be built differently if the decision changed to what the apps do, largest first (the order is my judgement). "You" is Daniel.

### "Which Claude Code features", point 7c: DM Bench never answers a Harness Request by itself

- **DM Bench:** every permission, question and plan approval the Harness waits on is answered by you.
- **T3 Code:** answers many itself (all read in code, none run).
  - Harnesses on the ACP protocol (the one DM Bench would use for Antigravity): when the chosen mode does not say "ask", T3 answers allow or decline. `packages/provider-acp/src/server/adapter.ts:9162` and `:9165`: "if (disposition !== \"ask\") {" and "? selectAutoApprovedPermissionOption(answerableParams)".
  - Codex in Full access: `apps/server/src/orchestration-v2/Adapters/CodexAdapter.ts:7521` and `:7528`: "context.input.runtimePolicy.runtimeMode === \"full-access\" &&" … "decision: \"accept\",".
  - Claude, when its mode needs no approval: `ClaudeAdapter.ts:15630-15632`: "if (!requiresClaudeApproval(context)) {" "return {" "behavior: \"allow\",".
  - Claude's plan approval (`ExitPlanMode`): T3 answers "deny" itself and shows you the plan instead, `ClaudeAdapter.ts:15613`: "\"The client captured your proposed plan. Stop here and wait for the user's feedback or implementation request in a later turn.\",".
  - After you once chose "allow for this session", Codex requests of that kind are answered from that earlier choice: `CodexAdapter.ts:7532-7534`: "if (allowance.has(\"command\")) {" "return {" "decision: \"acceptForSession\",".
  - Muse's sub-workers in Full access: `packages/provider-muse/src/server/adapter.ts:1244`: "const autoApprove = child && input.runtimePolicy.runtimeMode === \"full-access\";".
  - It also lets another agent answer a user question (not a permission): `apps/server/src/mcp/toolkits/thread/tools.ts:165`: "… respond: answer one with `answers`; this cannot approve a permission request."
- **Orca:** also answers many itself.
  - Claude in Full access: `src/main/claude/structured/permissions/claude-structured-inbound-control.ts:125-126`: "if (fullAccess && toolName && !needsUserAnswer(toolName, options)) {" "return Promise.resolve({ behavior: 'allow', updatedInput: input, ...echoed })". Questions and plan approval are excepted (same file, line 47: "/** Questions and plan approval need the user's answer, not a permission; Full access never answers them. */").
  - ACP harnesses in Full access: `src/main/acp/requests/acp-structured-permission-handler.ts:51`: "const allow = request.options.find((option) => option.kind === 'allow_once')". The same file also approves some file edits in Orca's own scratch folder and some Antigravity requests (`:79`, `:128`).
  - Read-only background chats: `src/main/codex/structured/prompts/codex-structured-read-only.ts:130`: "return { result: { decision: 'decline' } }".
- **Class:** neither, solved differently. Both answer by themselves, mostly inside a mode you picked.
- **What forced it:** nothing recorded: no reason is given for "never answers". Your own words on this point were about the apps, "like t3code and orca", and "as soon as harness 2 arrives it needs to be DM Bench permission system that translates to each harness". The session read them as "modes of DM Bench's own plus the answers a Harness Request offers, which is what both apps have", added "DM Bench still never answers a Harness Request by itself; the harness enforces", and the record says you confirmed the reading.
- **Following the apps would be:** when the chosen mode already settles a request, DM Bench answers it itself (allow in Full access, for example), and asks you only when the mode says to ask (inferred).

### "Which Claude Code features", point 7d: the Harness enforces the permission modes

- **DM Bench:** DM Bench only sets the Harness's mode; the Harness decides what it may do.
- **T3 Code:** partly the Harness, partly T3. For Pi, T3's own add-on stops each tool call and asks: `packages/provider-pi/src/server/mcpExtension.ts:624` and `:642`: "if (mode === \"full-access\") return;" … "return { block: true, reason: `${event.toolName} was declined in T3 Code.` };". For ACP harnesses T3's own policy code decides allow, ask or deny (`packages/provider-acp/src/server/adapter.ts:9162-9167`).
- **Orca:** partly too. Claude and Codex enforce their own mode, but for ACP harnesses Orca answers the requests according to its own mode (`acp-structured-permission-handler.ts:44`: "// Do not auto-approve questions or permissions outside a confirmed full-access mode.").
- **Class:** neither, solved differently.
- **What forced it:** nothing recorded: no reason is given (it stands in the same sentence as 7c).
- **Following the apps would be:** an Adapter may enforce a mode itself where its Harness cannot (inferred).

### ADR 0015 and "What a harness may change on the user's machine", point 7: DM Bench never changes a Harness's own files by itself, only when your action names the write

- **DM Bench:** it writes to a Harness's settings, MCP (tool server), hook (script the Harness runs at set moments), skill or plugin files only as the direct result of something you did that names the write.
- **T3 Code:** I found no write to these files (read in code, search not exhaustive). `docs/user/tools.md:17`: "written into the agent's config don't, so the form asks for them again. T3 Code never changes those". "Always allow this session" stays in the session: `apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:5526`: "destination: \"session\",". One click passes a lasting choice to Codex, which then saves it itself (the saving is inferred): `apps/server/src/provider/CodexMcpElicitation.ts:357`: "...(persist ? { _meta: { persist } } : {}),".
- **Orca:** the opposite for hooks and trust, without asking. `src/shared/settings/default-global-settings.ts:264`: "agentStatusHooksEnabled: true," and `:266`: "agentWorkspaceTrustEnabled: true,". `src/main/claude/hook-service.ts:235`: "writeHooksJson(configPath, nextConfig)". For some harnesses' tool-server files it does ask first: `src/renderer/src/components/settings/mcp-servers/McpServerAgentsGroup.tsx:111`: "title: t('settings.mcpServers.fileAgent.title', 'Let Orca edit {{agent}}’s MCP file?', {".
- **Class:** T3 Code only. Orca installs hooks and records trust by default.
- **What forced it:** nothing recorded beyond the session's recommendation, which you confirmed ("The seven points sound good."). The ADR's reason: "such a write changes how the harness behaves everywhere, and DM Bench cannot take it back from the machines it has been shared to."
- **Following the apps would be:** they differ. In common: both keep a user's own tool-server entries as they are unless the user acts, and both let their own additions reach a Harness through launch options where the Harness allows it (inferred).

### "What a harness may change", point 1c: no Harness starts in a Project folder before a yes

- **DM Bench:** without Project Trust nothing is started there.
- **T3 Code:** nothing holds a Harness back for trust (same search as point 1a).
- **Orca:** nothing holds it back either; with trust pre-writing switched off it just skips the write. `src/main/claude/structured/launch/claude-structured-workspace-trust.ts:58`: "if (!shouldPreTrustAgentWorkspace(settings?.agentWorkspaceTrustEnabled, repoDecision)) {" followed by "return".
- **Class:** neither, solved differently.
- **What forced it:** nothing recorded beyond the recommendation you confirmed. The Question reports that Claude Code for Desktop starts nothing of the folder while its dialog is open.
- **Following the apps would be:** a Harness starts as soon as you send a message (inferred).

### "What a harness may change", point 1a: DM Bench asks its own Project Trust question, once, when a folder becomes a Project

- **DM Bench:** asks whether Harnesses may run what the folder itself brings along (hooks, tool servers).
- **T3 Code:** no such question found (read in code). Searched `apps` and `packages` for `hasTrustDialogAccepted`, `trust_level`, `trustedWorkspaces`, `do you trust`, `trust this folder`, `projectTrust`, `folderTrust`, `workspaceTrust`: nothing that asks. For one harness it answers yes by itself: `packages/provider-muse/src/server/sdk.ts:146`: "args.push(\"--trust-workspace\");". For Pi it leaves the matter to Pi and warns when Pi skipped a folder (`packages/provider-pi/src/server/mcpExtension.ts:349`: "Pi did not load project settings, extensions, skills, prompts, MCP servers or system prompt files for ${ctx.cwd} because the folder is not trusted. …").
- **Orca:** does not ask. By default it answers the Harness's own trust question for you. `src/shared/settings/default-global-settings.ts:266`: "agentWorkspaceTrustEnabled: true,". `src/renderer/src/components/settings/agents/behavior/agent-workspace-trust-copy.ts:16`: "'Agents launched by Orca skip the trust prompt and load project hooks and settings immediately. Turn off here or per repository to allow prompts. …'". You can switch this off globally or per repository ("Trust project" / "Let agents ask"); then the Harness's own question appears, which Orca can show as a card over a terminal agent (`src/renderer/src/i18n/locales/en.json:24162`: "\"title\": \"Trust this folder?\",").
- **Class:** neither, solved differently. Orca trusts automatically with an opt-out; T3 Code leaves it to the Harness, which for Claude Code driven this way runs the folder's hooks unasked (Anthropic's page, not run).
- **What forced it:** nothing recorded beyond the recommendation you confirmed. The ticket's Question reports that Claude Code for Desktop asks such a question; the resolution does not give that as the reason.
- **Following the apps would be:** no trust question of DM Bench's own; a folder's hooks and tool servers run when a Harness starts there (inferred).

### "Which Claude Code features", point 12e: a view and editor of Claude Code's plugins

- **DM Bench:** manage plugins.
- **T3 Code:** reads which plugins are installed to offer their skills (`apps/server/src/provider/Drivers/ClaudeSkills.ts:678`: ".readFileString(path.join(pluginsPath, \"installed_plugins.json\"))"); no install or on/off screen found.
- **Orca:** the same (`src/main/skills/discovery/claude-plugin-skill-sources.ts:43`: "installedPlugins: pathApi.join(claudeConfigDir, 'plugins', 'installed_plugins.json'),").
- **Class:** neither, not in the apps.
- **What forced it:** a sentence of `VISION.md`, line 132: "I want to be able to modify all settings, skills, MCPs etc. inside the coding agents (Claude Code, Codex, Antigravity, Pi etc.) as well."
- **Following the apps would be:** plugins are managed in the Harness, and DM Bench only shows their skills (inferred).

### "Which Claude Code features", point 12b: a view and editor of Claude Code's list of permission rules

- **DM Bench:** see and change the allow, ask and deny rules.
- **T3 Code:** no list or editor found (searched `apps/web/src` for `permission rules`, `allow rules`, `deny rules`, `permissions.allow`). It only adds rules for one session.
- **Orca:** none found (same search in `src/renderer/src`).
- **Class:** neither, not in the apps.
- **What forced it:** a sentence of `VISION.md`, line 132: "I want to be able to modify all settings, skills, MCPs etc. inside the coding agents (Claude Code, Codex, Antigravity, Pi etc.) as well."
- **Following the apps would be:** no rule list (inferred).

### "Which Claude Code features", point 12c: a view and editor of Claude Code's hooks

- **DM Bench:** see and change the hooks.
- **T3 Code:** none found (searched `apps/web/src` for `hooks list`, `configured hooks`, `hooks editor`).
- **Orca:** none found (same search in `src/renderer/src`).
- **Class:** neither, not in the apps.
- **What forced it:** a sentence of `VISION.md`, line 132: "I want to be able to modify all settings, skills, MCPs etc. inside the coding agents (Claude Code, Codex, Antigravity, Pi etc.) as well."
- **Following the apps would be:** no hooks view (inferred).

### "Which Claude Code features", point 12d: a view and editor of Claude Code's memory

- **DM Bench:** see and change what `/memory` covers.
- **T3 Code:** no memory screen found (searched `apps/web/src` for `MEMORY.md`, `autoMemory`). Project instruction files can be opened as ordinary files (inferred).
- **Orca:** no screen for Claude's memory; its `MEMORY.md` screens belong to Orca's own bots. Instruction files are ordinary files: `docs/site/content/docs/agents/hooks-memory.mdx:20`: "Orca surfaces them in the file explorer like any other file so you can edit them inline."
- **Class:** neither, not in the apps.
- **What forced it:** a sentence of `VISION.md`, line 132: "I want to be able to modify all settings, skills, MCPs etc. inside the coding agents (Claude Code, Codex, Antigravity, Pi etc.) as well."
- **Following the apps would be:** instruction files are edited as ordinary files (inferred).

### "Which Claude Code features", point 12f: a view and editor of Claude Code's sandbox settings

- **DM Bench:** see and change the sandbox settings.
- **T3 Code:** none found; its Claude settings are only these: `packages/contracts/src/settings.ts:970`: "order: [\"binaryPath\", \"homePath\", \"autoCompactWindow\", \"idleCompaction\", \"launchArgs\"],".
- **Orca:** none found (searched `src/renderer/src` for `sandbox settings`, `SandboxSettings`).
- **Class:** neither, not in the apps.
- **What forced it:** a sentence of `VISION.md`, line 132: "I want to be able to modify all settings, skills, MCPs etc. inside the coding agents (Claude Code, Codex, Antigravity, Pi etc.) as well."
- **Following the apps would be:** no sandbox screen (inferred).

### "Which Claude Code features", point 12a: a view of Claude Code's status, after slice 1

- **DM Bench:** its own view of what `/status` shows.
- **T3 Code:** no single view; the pieces are spread out, for example version and account on the provider card: `apps/web/src/components/settings/ProviderInstanceCard.tsx:878`: "Authenticated as{\" \"}".
- **Orca:** the same: pieces, such as "Copy Session ID" and its own panel of tool servers (`src/shared/agent-session/view/structured-agent-session-composer.ts:240`: "if (command?.name === 'mcp' && controller.openMcpPanel) {").
- **Class:** neither, solved differently.
- **What forced it:** a sentence of `VISION.md`, line 132: "I want to be able to modify all settings, skills, MCPs etc. inside the coding agents (Claude Code, Codex, Antigravity, Pi etc.) as well."
- **Following the apps would be:** no status view; each fact sits where it is used (inferred).

### "Which Claude Code features", point 5a and 5b: an unknown `/name` is checked before sending and held back, the same way for every Harness

- **DM Bench:** a message starting with a `/name` that is not a declared Slash Command is not sent; the text stays with a line saying so and a "Send as a message" button.
- **T3 Code:** handles a few names itself and passes every other `/name` to the Harness; no check found (searched `apps/web/src`, `apps/server/src/orchestration-v2`, `packages/shared/src`, `packages/client-runtime/src` for `unknown command`, `not a command`). The names it takes are matched one by one, for example `packages/shared/src/composerTrigger.ts:253`: "export function isForkComposerCommand(text: string): boolean {". That the rest goes through was run for `/rewind` and `/status` in an earlier probe (snapshot of 24 December), not by me.
- **Orca:** the same. `src/shared/agent-session/view/structured-agent-session-composer.ts:265`: "return { handled: false, accepted: false, error: null }" (not Orca's, so it is sent). `docs/site/content/docs/agents/native-chat.mdx:120`: "Agent-owned commands pass through to the agent instead of being rejected by the chat surface." Its one block is a short list in Claude chats (`src/main/claude/structured/dispatch/claude-structured-dispatch-content.ts:209`: "const CLAUDE_RESET_COMMAND = /^\/(clear|reset|new)(?:\s|$)/"), with "This command isn't available in {{agent}} chats, so it was not sent."
- **Class:** neither, solved differently.
- **What forced it:** nothing recorded beyond the session's recommendation. The record gives facts: Anthropic says an unmatched name goes to the Model and "spends a model turn", and in T3 Code with Codex `/status` went to the Model, which made up a reply.
- **Following the apps would be:** send whatever is typed to the Harness, except the names DM Bench answers itself (inferred).

### "Which Claude Code features", point 8d: cutting the conversation back is each Harness's own; a Harness that cannot has no rewind

- **DM Bench:** rewind is an optional Capability; the Harness does the cutting.
- **T3 Code:** where an ACP harness cannot cut its own conversation, T3 starts a fresh one with the kept history. `docs/user/providers-acp.md:49`: "Because ACP agents cannot rewind their own conversation, the next turn starts a fresh session with the kept conversation history."
- **Orca:** the same. `src/main/acp/session/acp-structured-agent-definitions.ts:35`: "// ACP has no stable rewind or goal methods: Orca rewinds into a fresh session."
- **Class:** neither, solved differently.
- **What forced it:** an earlier decision: the optional rewind Capability, point 14 of "The contract between DM Bench and a harness". The resolution's own facts name the ACP limit and that Antigravity is driven through ACP, and the point does not say what happens there.
- **Following the apps would be:** rewind works on every Harness; where the Harness cannot cut its conversation, DM Bench starts a new one from the Session Record (inferred).

### "What a harness may change", point 9b: Antigravity's folder stays where it is too (no `GEMINI_HOME`)

- **DM Bench:** Antigravity conversations land where the terminal puts them.
- **T3 Code:** gives Antigravity a private home of T3's own, with your global rules, tool-server file and skills linked in. `apps/server/src/provider/antigravityAuthSupport.ts:254`: "GEMINI_HOME: profile.geminiHome,".
- **Orca:** gives each Antigravity chat a storage folder of Orca's own (`src/main/antigravity/antigravity-session-store-hooks.ts:29`: "'--app-data-dir',"), and when it resumes a terminal conversation it copies it there and then deletes the original (`src/main/antigravity/antigravity-session-migration.ts:273`: "await fs.rm(mainDb, { force: true })"), only after the same conversation reopened.
- **Class:** neither, solved differently.
- **What forced it:** nothing recorded beyond the recommendation you confirmed. The point's reason: "conversation files land where the terminal puts them".
- **Following the apps would be:** Antigravity conversations are kept in a folder DM Bench owns, so a terminal `agy` does not list them (inferred).

### "What a harness may change", point 10: DM Bench stays out of Antigravity's sign-in

- **DM Bench:** you sign in inside Antigravity itself; looked at again when its Harness Adapter is built.
- **T3 Code:** runs the sign-in itself, separate from the terminal's. `docs/user/providers-antigravity.md:3`: "with a T3-managed CLI installation and sign-in separate from your terminal or IDE". `apps/server/src/provider/AntigravityAuth.ts:87`: "/** `agy acp --login`: it prints a Google link and reads the code the Antigravity page shows. */".
- **Orca:** also signs in from the app. `src/main/antigravity/antigravity-chat-sign-in.ts:1`: "// Signs agy itself in from Orca: `agy login --no-browser` (`agy acp --login` on an agy without it)". For a Google account that is the same login the terminal uses (`:4`); other methods use a home Orca owns (`antigravity-agy-orca-home.ts:1-2`).
- **Class:** neither, solved differently (both manage the sign-in; DM Bench does not). The two differ in where the Google login lives: T3 Code's own, Orca's shared with the terminal.
- **What forced it:** an earlier decision, ADR 0002 ("sign-in stays inside the harness"). You raised it yourself: "yes but I guess we may then need to manage antigravitys sign in as well, seeing that t3code and orca sure do it for a good reason", asked "how easy would it be to later follow suit with t3code and orca?" and then confirmed staying out.
- **Following the apps would be:** DM Bench offers Antigravity's sign-in in its own interface, and ADR 0002 changes for Antigravity (inferred). T3 Code's code notes that some `agy` versions keep Google sign-ins "in one OS keyring entry for every profile" (`antigravityAuthSupport.ts:245-246`), which is part of what a private sign-in has to work around.

### "What a harness may change", point 5b: a yes is also recorded in the Harness (for Claude Code in `~/.claude.json`)

- **DM Bench:** writes `hasTrustDialogAccepted` for the folder, after a probe.
- **T3 Code:** writes nothing of the kind; `hasTrustDialogAccepted` and `trust_level` appear nowhere under `apps` or `packages` (searched). Codex may write its own trust when T3 starts a thread, depending on your Codex settings (read in Codex's source, `references/codex/codex-rs/app-server/src/request_processors/thread_processor.rs:1670-1682`, not T3's code).
- **Orca:** writes it, without asking. `src/main/claude/configuration/claude-folder-trust-file.ts:62`: "? { ...entry, hasTrustDialogAccepted: true }". The hard part it built: it takes Claude Code's own lock file (`claude-global-config-lock.ts:22`: "lockfilePath: `${configFile}.lock`,"), reads again under the lock, swaps in a new file in one step and keeps the file's permissions. For a subfolder of a Git repository it also trusts the repository root (`src/main/agent-launch/trust/execution-host-workspace-trust.ts:118`: "const gitRoot = await resolveClaudeGitTrustRoot(storedPath)").
- **Class:** Orca only. T3 Code leaves the Harness's file alone.
- **What forced it:** nothing recorded beyond the recommendation you confirmed. The point's reason: "Without the entry Claude Code does not use the folder's own allow rules, so a Project would behave differently from the terminal."
- **Following the apps would be:** they differ: write it by default (Orca) or never (T3 Code) (inferred).

### "What a harness may change", point 2: "No" means no Session in that Project, the question comes again next time, and there is no reduced mode

- **DM Bench:** a no blocks the Project until a later yes.
- **T3 Code:** has no question, so no "no" (same search as point 1a).
- **Orca:** the nearest thing is the choice "Let agents ask" (`src/renderer/src/components/agent-workspace-trust/agent-workspace-trust-decision-copy.ts:8`). The agent still starts; Orca only stops writing the trust entry (`src/shared/agent-launch/permissions/agent-workspace-trust-decision.ts:22`: "return globalEnabled !== false && repoDecision !== 'agent-asks'"). For terminal agents the Harness's own question then appears; a chat driven through Claude's program library has none (inferred).
- **Class:** neither, solved differently.
- **What forced it:** nothing recorded beyond the recommendation you confirmed.
- **Following the apps would be:** declining trust never blocks a Session (inferred).

### "What a harness may change", point 6a: one Project Trust holds for every Harness, and each Harness Adapter carries it into its Harness

- **DM Bench:** one answer per Project, for all Harnesses.
- **T3 Code:** no shared trust; each harness is handled on its own (Muse is trusted automatically, `packages/provider-muse/src/server/sdk.ts:146`; Pi is left to Pi, `mcpExtension.ts:349`).
- **Orca:** one setting and one per-repository choice for all harnesses it has a trust writer for (`src/shared/agent-launch/permissions/agent-workspace-trust-decision.ts:22`: "return globalEnabled !== false && repoDecision !== 'agent-asks'"; the writers are chosen per harness in `src/shared/agent-launch/catalog/tui-agent-config.ts`, field `preflightTrust`, lines 26-299). Pi has no writer.
- **Class:** Orca only. Judgement call: Orca's single thing is a setting, not an answer you gave.
- **What forced it:** nothing recorded beyond the recommendation you confirmed.
- **Following the apps would be:** they differ (inferred).

### "What a harness may change", point 5a: a Project Trust is kept in DM Bench's own data

- **DM Bench:** DM Bench stores the answer itself.
- **T3 Code:** stores no trust decision for a project (same search as point 1a).
- **Orca:** stores a per-repository choice in its own data, set in settings and not asked: `src/shared/rpc-contract/projects/repo-update-params.ts:88`: "agentWorkspaceTrust: z.enum(['pre-trust', 'agent-asks']).optional(),". With nothing chosen, the repository counts as trusted.
- **Class:** Orca only. Judgement call: Orca's stored value is a preference, not a recorded answer to a question.
- **What forced it:** nothing recorded beyond the recommendation you confirmed.
- **Following the apps would be:** they differ; T3 Code keeps nothing and Orca keeps an opt-out (inferred).

### "What a harness may change", point 11a: DM Bench never updates a Harness

- **DM Bench:** no update button and no automatic update.
- **T3 Code:** updates on a click, and automatically if you turn it on. `docs/user/updating.md:43`: "Open **Settings → Providers** and click **Update now** on individual providers or **Update all**". `packages/contracts/src/settings.ts:1567`: "autoUpdateProviders: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),".
- **Orca:** updates a native Claude Code install by itself by default. `docs/site/content/docs/settings.mdx:113`: "by default, Orca installs updates for native Claude Code installations on macOS and Linux while Claude is idle, and offers reminders for other agents and installations."
- **Class:** neither, solved differently.
- **What forced it:** nothing recorded beyond the recommendation you confirmed.
- **Following the apps would be:** an "update" action for installed Harnesses (both have one way or another to run it); they differ on whether it happens unasked (inferred).

### "What a harness may change", point 12b: when Claude Code's conversation file is gone, DM Bench says the Session cannot be continued and names the setting

- **DM Bench:** the Session stays readable, cannot be continued in slice 1, and the notice names `cleanupPeriodDays`.
- **T3 Code:** continues anyway, in a new Claude conversation that gets the history from T3's own record. `apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:18560-18561`: "// This home (CLAUDE_CONFIG_DIR) has no such conversation, e.g. after a move to" "// another instance; failing hands the thread's history to a fresh session."
- **Orca:** says so and tells you to start a new chat. `src/shared/agent-session/failures/agent-session-failure-copy.ts:38`: "savedConversationMissing: \"{{agent}} couldn't find this chat's saved conversation.\"," and `:14`: "export const START_NEW_CHAT = 'Start a new chat to continue.'". It does not mention the setting.
- **Class:** neither, solved differently. Close to Orca only: Orca differs from DM Bench in not naming the setting.
- **What forced it:** an earlier decision: vertical slice 1 has no Handoff (the point: "Vertical slice 1 has no Handoff, so a Session whose Claude Code conversation file is gone stays readable and cannot be continued"). No reason is recorded for naming the setting.
- **Following the apps would be:** they differ: carry on in a fresh conversation (T3 Code) or say it is gone and offer a new chat (Orca) (inferred).

### "What a harness may change", point 12c: later, DM Bench keeps its own copy of the Claude conversation through the Agent SDK's `sessionStore` option

- **DM Bench:** on the list for after slice 1: a second copy of Claude Code's own conversation data, so it can be continued after the file is deleted.
- **T3 Code:** keeps no copy of Claude's file for this; `sessionStore` not found in `apps/server/src` or `packages/*/src` (searched, tests excluded). It hands its own record's history to a fresh conversation instead (point 12b). The same ticket's Handoff (ADR 0013) is the DM Bench counterpart of that.
- **Orca:** uses `sessionStore` only as an adapter to rename and fork conversations (`src/main/claude/transcripts/claude-provider-session-rename.ts:18`: "sessionStore: {"), not to keep a copy.
- **Class:** neither, solved differently.
- **What forced it:** nothing recorded beyond the recommendation you confirmed.
- **Following the apps would be:** no copy of the Harness's conversation; after deletion either a new conversation fed from the app's own record or a fresh chat (inferred).

### "What a harness may change", point 7, second sentence: what DM Bench supplies goes in per Harness Conversation through its start options

- **DM Bench:** tool servers and the like are handed to one conversation when it starts, and nothing is installed into the Harness's files.
- **T3 Code:** the same way. `apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:3085`: "...(input.mcpServers === undefined ? {} : { mcpServers: input.mcpServers }),". For Pi it passes its own extension file on the command line: `packages/provider-pi/src/server/mcpInjection.ts:298`: "args.push(\"--extension\", input.extensionPath);".
- **Orca:** partly. Claude and Codex chats get tool servers at launch (`src/main/claude/structured/launch/claude-bot-session-options.ts:48`: "? { mcpServers: await claudeServerConfigs(tools.servers), mcpServersDelivery }"), but it also installs files into the Harness's own folders: hooks (`src/main/claude/hook-service.ts:235`) and, for Pi, extension files (`src/main/pi/managed-extensions/titlebar-extension-service.ts:155`: "mkdirSync(extensionsDir, { recursive: true })").
- **Class:** T3 Code only.
- **What forced it:** nothing recorded beyond the recommendation you confirmed. It follows from ADR 0015, whose consequence reads: "A feature another app builds by installing a hook or an MCP entry has to be built in DM Bench another way".
- **Following the apps would be:** they differ; both use start options for tool servers in Claude and Codex chats (inferred).

### "Which Claude Code features", point 6a: Claude Code's own permission mode is switched in DM Bench, as a Harness Option

- **DM Bench:** in vertical slice 1 the picker offers Claude Code's own modes, not DM Bench's.
- **T3 Code:** offers its own four names for every harness and translates them. `apps/web/src/components/chat/runtimeModeConfig.ts:23`, `:28`, `:33`, `:38`: "`Supervised`", "msg(\"Auto-accept edits\")", "`Auto`", "msg(\"Full access\")".
- **Orca:** the same approach. `src/renderer/src/components/native-chat/session/options/controls/native-chat-permission-mode-labels.ts:33-39`: "'Ask for approval'", "'Accept edits'", "'Approve for me'", "'Full access'".
- **Class:** neither, solved differently. Judgement call: you can change Claude's mode in the app in all three; the difference is whose set of modes you see. It lasts only until point 7 is built.
- **What forced it:** nothing recorded beyond the session's recommendation.
- **Following the apps would be:** one set of DM Bench mode names from the start, translated to Claude's (inferred).

### "Which Claude Code features", point 12g: adding a folder to a Session

- **DM Bench:** add an extra folder to one Session (Claude Code's `/add-dir`).
- **T3 Code:** adds folders per project, not per conversation: `apps/web/src/components/settings/ProjectRepositoriesSettings.tsx:156`: "<T>Add folder</T>". A running conversation gets the change when Claude restarts (`apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:4545`: "// Folders are fixed when a query starts, so a changed list needs a new one.").
- **Orca:** no control in the chat; only a `--add-dir` you type into the agent's launch arguments is passed on (`src/main/claude/structured/launch/claude-structured-launch-args.ts:74`: "if (flag === 'add-dir') {").
- **Class:** T3 Code only (for having a control at all; T3's is per project, DM Bench's point says per Session).
- **What forced it:** a sentence of `VISION.md`, line 132: "I want to be able to modify all settings, skills, MCPs etc. inside the coding agents (Claude Code, Codex, Antigravity, Pi etc.) as well."
- **Following the apps would be:** they differ; in both the extra folder is set before the conversation starts (inferred).

### "Which Claude Code features", point 11c: a browser of past workflow runs, after slice 1

- **DM Bench:** a place to look through earlier Claude Code workflow runs.
- **T3 Code:** none for Claude's runs found; they stay in their thread. (T3's "Workflows" page is its own scripting feature, `docs/user/workflows.md:3`: "Workflows (Labs) are durable TypeScript scripts that chain agents".)
- **Orca:** none found; a workflow is one row among background tasks (`src/renderer/src/components/native-chat/tools/tasks/dock/worker-dock-labels.ts:37`: "return t('components.native-chat.workerDock.workflow', 'Workflow')"). Searched `src/renderer/src`, `src/main/claude`, `src/main/ai-vault` and `src/shared/agent-session` for `workflow run`, `workflow history`, `workflowRuns`: nothing for Claude's runs.
- **Class:** neither, not in the apps.
- **What forced it:** nothing recorded beyond the session's recommendation.
- **Following the apps would be:** no run browser (inferred).

### "Which Claude Code features", point 11b: a pane of their own for background tasks, after slice 1

- **DM Bench:** background tasks get a separate pane.
- **T3 Code:** has a right-hand panel for subagents (`apps/web/src/components/chat/ThreadSubagentsPanel.tsx:839`: "export function ThreadSubagentsPanel({ threadRef }: { readonly threadRef: ScopedThreadRef }) {"); shell commands stay in a "Details" list in the timeline (`BackgroundWorkDetails.tsx:266`).
- **Orca:** no separate pane found; a strip with a small floating dock and popover inside the chat (`docs/site/content/docs/agents/native-chat.mdx:139`: "expand it for grouped rows with names, state dots, and elapsed time").
- **Class:** T3 Code only. Judgement call: T3's panel covers subagents and workflows, not all background tasks; if that does not count, it is "neither, solved differently".
- **What forced it:** nothing recorded beyond the session's recommendation.
- **Following the apps would be:** they differ; both at least list the tasks next to the conversation (inferred).

### "Which Claude Code features", point 16: export of a Session, low on the list

- **DM Bench:** a whole Session can be exported.
- **T3 Code:** none. `docs/user/thread-migration.md:16`: "T3 Code does not have a whole-thread export command."
- **Orca:** none for a Claude chat found. The only "Export the session to HTML" is the OMP harness's own command (`src/shared/native-chat/input/commands/native-chat-slash-commands.ts:133`: "{ name: 'export', description: 'Export the session to HTML' },"). Its session history can open or reveal the raw log file (`docs/site/content/docs/agents/session-history.mdx:57-58`).
- **Class:** neither, not in the apps.
- **What forced it:** nothing recorded beyond the session's recommendation.
- **Following the apps would be:** no export (inferred).

### "Which Claude Code features", point 17: agent teams are waited for

- **DM Bench:** nothing until Anthropic offers a route for a program.
- **T3 Code:** nothing for teams; it only names the task kind, `apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:4719`: "\"in_process_teammate\",".
- **Orca:** offers teams, but in terminals only, through its own launch command: `src/main/runtime/terminal/launch/claude-agent-teams-shim-env.ts:47`: "env: { CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: '1' }"; `docs/site/content/docs/agents/supported.mdx:30`: "Disabled by default — enable under Settings → Agents to launch via `orca claude-teams` with native panes for each teammate".
- **Class:** T3 Code only. Orca has teams, through a terminal that `VISION.md` rules out for DM Bench (line 59: "I never want to see any terminal through our app").
- **What forced it:** nothing recorded beyond the session's recommendation; the facts give Anthropic's line that with the SDK "Claude doesn't spawn teammates".
- **Following the apps would be:** they differ: nothing in the chat in either; Orca's route needs a terminal (inferred).

### "Which Claude Code features", point 1b: in vertical slice 1 nothing is sent by itself after a usage limit

- **DM Bench:** no automatic "continue" until point 10 is built.
- **T3 Code:** can, but off unless you turn it on. `packages/contracts/src/settings.ts:1649`: "autoResumeLimitedThreads: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),".
- **Orca:** on by default. `src/shared/native-chat/settings/native-chat-usage-limit-auto-continue.ts:7`: "/** On by default: when a chat stops on a usage limit with a known reset time, send it …".
- **Class:** T3 Code only (its default). Orca sends by itself unless you cancel.
- **What forced it:** nothing recorded. The resolution records your remark "I'm Claude ultra subscription so I have no 5h limit" under the facts, without saying it decided this.
- **Following the apps would be:** they differ on the default; both offer automatic continue as a choice (inferred).

### "Which Claude Code features", point 4: the id of a Session's Harness Conversation can be copied

- **DM Bench:** you can copy Claude Code's own conversation id, for `claude --resume <id>` in a terminal.
- **T3 Code:** no copy of Claude's id found. The thread menu copies T3's own id: `apps/web/src/components/threadActionMenu.logic.ts:302`: "{ id: \"copy-thread-id\", label: resolve(msg(\"Thread ID\")), …". Searched `apps/web/src` and `apps/mobile/src` for `nativeThreadId`, `nativeSessionId`, `claude --resume`, `resume command`: nothing shown to the user.
- **Orca:** yes. `src/renderer/src/components/native-chat/pane/actions/NativeChatProviderSessionIdMenuItem.tsx:30`: "{t('components.terminalPane.TerminalContextMenu.copySessionId', 'Copy Session ID')}", filled from the Harness's id (`NativeChatStructuredPaneMenuItems.tsx:31`: "const providerSessionId = useAgentStatus(paneKey)?.providerSession?.id"). Its session history also copies the whole terminal command: `docs/site/content/docs/agents/session-history.mdx:56`: "**Copy resume command** — copies the same shell command to the clipboard for use in an external terminal."
- **Class:** Orca only.
- **What forced it:** nothing recorded beyond the session's recommendation. The point's reason: it "is the way back to the terminal if DM Bench fails in the middle of a task."
- **Following the apps would be:** they differ (inferred).

### "What a harness may change", point 1b: the trust question names the folder's files that can run code

- **DM Bench:** the question lists those files.
- **T3 Code:** nothing of this kind for Harness files (same search as point 1a). For its own worktree commands it does show the exact commands before running them: `docs/user/multi-repo-projects.md:82`: "T3 Code prompts you to approve the exact `create` and `remove` command strings on web/desktop before running them".
- **Orca:** no such list at trust time. A settings page lists a repository's tool servers read-only (`docs/site/content/docs/agents/mcp-servers.mdx:59`: "Under **From this repo's files**, the servers defined in the repository's own `.mcp.json` (or `.cursor/mcp.json`) are listed read-only"). For its own script file `orca.yaml` it has a dialog with "Don't run", "Run once", "Always trust" (`src/renderer/src/components/sidebar/workspace-creation/hook-trust/OrcaYamlTrustDialog.tsx:200`: "{t('worktree.setupTrust.alwaysTrust', 'Always trust')}").
- **Class:** neither, not in the apps.
- **What forced it:** nothing recorded beyond the recommendation you confirmed.
- **Following the apps would be:** no list of the folder's Harness files (inferred).

### "What a harness may change", point 4: DM Bench asks once per Project and not again when the folder's files change

- **DM Bench:** one answer holds; a second question is on the later list.
- **T3 Code:** no trust question. For its own worktree commands it does ask again after a change: `docs/user/multi-repo-projects.md:82`: "Approvals are stored per environment and invalidated if the command string in `t3.json` changes."
- **Orca:** no trust question for Harness files; the written trust just stays (`agent-workspace-trust-copy.ts:16`: "Existing trust stays in place."). For its own `orca.yaml` scripts it remembers approvals by a fingerprint of the content (`src/renderer/src/lib/workspace/creation/setup/workspace-setup-trust.ts:71`: "const hashes = approvedOrcaHookContentHashes(state.trustedOrcaHooks, repoId, 'setup')"), so a changed script is asked about again (inferred from that).
- **Class:** neither, not in the apps. Both do re-ask for their own project scripts, which is a different thing from Harness files.
- **What forced it:** nothing recorded beyond the recommendation you confirmed. The resolution notes that a sentence put to you with this question was not supported by the pages read (it said Claude Code in the terminal "asks again only for a new `.mcp.json` server").
- **Following the apps would be:** no question for Harness files at all (inferred).

### "What a harness may change", point 3: DM Bench asks once even where the Harness already trusts the folder

- **DM Bench:** its own question never depends on reading the Harness's file.
- **T3 Code:** asks nothing.
- **Orca:** asks nothing. It does read Claude's file, and writes only if the entry is missing: `src/main/claude/configuration/claude-folder-trust-file.ts:52-54`, "const alreadyTrusted = folderKeys.every((key) => {" … "return isPlainRecord(entry) && entry.hasTrustDialogAccepted === true".
- **Class:** neither, not in the apps.
- **What forced it:** nothing recorded. The point's own reason: "It is one click, and DM Bench's rule then never depends on reading a harness's file."
- **Following the apps would be:** no question in either case (inferred).

### "What a harness may change", point 6b: Codex may record its own trust once you have given Project Trust

- **DM Bench:** a trust entry in Codex's config is allowed after your yes.
- **T3 Code:** neither sets nor blocks it. It starts Codex's server (`apps/server/src/provider/codexLaunchArgs.ts:27`: "return [\"app-server\", ..."), and Codex itself may write the entry, with no yes from you (Codex's source, `thread_processor.rs:1670-1682` in `references/codex`; when it triggers is inferred).
- **Orca:** writes it itself by default, into your `~/.codex/config.toml` among others: `src/main/codex/trust/project-trust/codex-project-trust-transaction.ts:45`: "const updated = upsertProjectTrustContent(existing, projectPath, 'trusted')".
- **Class:** Orca only for "Codex ends up holding the trust"; in neither app does a yes from you come first.
- **What forced it:** nothing recorded beyond the recommendation you confirmed; it follows from ADR 0015's consequence "a Harness Adapter may then record the folder as trusted in its harness".
- **Following the apps would be:** Codex ends up trusting the folder without a question (inferred).

### "What a harness may change", point 6c: Pi gets its `--approve` flag once you have given Project Trust

- **DM Bench:** passes `--approve` (load this folder's Pi files) to Pi.
- **T3 Code:** does not add it. It tells you how to: `packages/provider-pi/src/server/mcpExtension.ts:349`: "… To trust every project, add --approve to Pi's launch arguments in T3 Code settings; …".
- **Orca:** does not add it. `--approve` found nowhere as a Pi flag (searched `src/main/pi` and `src/shared/agent-launch`); Pi chats only run with full access (`src/main/pi/rpc/launch/rpc-launch.ts:140`: "throw new Error('Pi structured chat supports full access only')").
- **Class:** neither, solved differently. Both leave Pi's folder trust to Pi's own saved decision.
- **What forced it:** nothing recorded beyond the recommendation you confirmed.
- **Following the apps would be:** no flag; Pi loads project files only if you trusted the folder in Pi itself (inferred).

### "What a harness may change", point 5c: a "no" is recorded in no Harness

- **DM Bench:** declining writes nothing into any Harness.
- **T3 Code:** has no question and writes no trust entry either way, so there is no "no" to handle.
- **Orca:** with "Let agents ask" it returns before writing anything (`src/main/claude/structured/launch/claude-structured-workspace-trust.ts:58-59`). It does not write an "untrusted" entry into your files.
- **Class:** Orca only. T3 Code has nothing to compare; in effect neither app ever records a "no".
- **What forced it:** nothing recorded beyond the recommendation you confirmed.
- **Following the apps would be:** no "no" is written anywhere (inferred).

### "What a harness may change", point 14b: the Claude Code Harness Adapter names the setting sources itself (user, project, local)

- **DM Bench:** states explicitly which settings files Claude Code loads, though leaving it out would load the same.
- **T3 Code:** leaves it out for chats, so the SDK's default applies. The only `settingSources` in the chat adapter is in a read of the settings, not the start of a chat: `apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:6983`: "settingSources: customHome ? [\"project\", \"local\"] : [\"user\", \"project\", \"local\"],".
- **Orca:** names them. `src/main/claude/structured/launch/claude-discovery-options.ts:6`: "export const CLAUDE_DEFAULT_SETTING_SOURCES = ['user', 'project', 'local'] as const".
- **Class:** Orca only. The result is the same in both apps; only the way of writing it differs.
- **What forced it:** an earlier decision: point 5 of "The contract between DM Bench and a harness" (your own setup loads as in the terminal). Naming them explicitly has no recorded reason.
- **Following the apps would be:** they differ only in wording; both load all three (inferred).

## 3. Follows both apps

### "Which Claude Code features", point 1a: a Turn stopped by a usage limit shows that, and when the limit resets

- **Class:** both.
- **T3 Code:** `apps/web/src/components/chat/UsageLimitRecoveryBanner.tsx:125`: "title: resolve(msg(\"Usage limit reached\"))," with the reset time as its description.
- **Orca:** `src/shared/agent-session/failures/agent-session-failure-copy.ts:211` and `:217`: "usageLimitReached: '{{agent}} hit its usage limit.'," and "usageLimitResetsAt: 'It resets at {{when}}.',".

### "Which Claude Code features", point 2a: background tasks and workflow runs show inside the Session

- **Class:** both.
- **T3 Code:** `apps/web/src/components/chat/BackgroundWorkDetails.tsx:266`: "aria-label={gt`Background work`}".
- **Orca:** `docs/site/content/docs/agents/native-chat.mdx:139`: "The background-task strip stays visible while work is live. Its summary counts agents, shells, monitors, workflows, and other tasks".

### "Which Claude Code features", point 2b: Stop ends the whole Turn

- **Class:** both.
- **T3 Code:** `apps/web/src/components/chat/ThreadActivityBanners.tsx:242`: "// One Stop interrupts the whole run, so it goes on one line only."
- **Orca:** `docs/site/content/docs/agents/native-chat.mdx:106`: "**Stop** ends the turn. For Claude it ends the process, including background commands and subagents".

### "Which Claude Code features", point 3: when Claude Code is not signed in, DM Bench says so and names the command to run

- **Class:** both (both also offer a sign-in button, see point 13).
- **T3 Code:** `apps/server/src/provider/ClaudeProvider.ts:1007`: "\"Claude Code is not signed in. Sign in to Claude Code in this provider's settings, or run `claude auth login`, then try again.\"".
- **Orca:** `src/shared/agent-session/failures/agent-session-failure-copy.ts:60`: "\"Claude isn't signed in. Run `{{loginCommand}}`, or choose an account in Claude Accounts settings.\",".

### "Which Claude Code features", point 5c: a first word with a second slash, such as a file path, counts as an ordinary message

- **Class:** both (in both it is sent as a message).
- **T3 Code:** `apps/server/src/orchestration-v2/ContextHandoffDelivery.ts:17`: "// A first word with a second slash is a path, not a command."
- **Orca:** sends anything it does not own, a path included: `src/shared/agent-session/view/structured-agent-session-composer.ts:265`: "return { handled: false, accepted: false, error: null }".

### "Which Claude Code features", point 5d: once DM Bench has its own version of a feature, typing its name opens that

- **Class:** both.
- **T3 Code:** `apps/web/src/components/chat/useComposerSend.ts:503`: "isUsageLimitsCommand(promptAtSend)" (likewise `/fork`, `/side`, `/btw`, `/clear`).
- **Orca:** `src/renderer/src/components/native-chat/composer/pickers/use-native-chat-resume-command.ts:77-78`: "In a structured chat, `/resume [search]` opens its Session History and `/fork` forks it; neither reaches the agent."

### "Which Claude Code features", point 6b: DM Bench's own permission modes are not in vertical slice 1

- **Class:** both, as to the feature: both have their own modes (quoted under point 6a), and DM Bench gets them with the second harness. This point only says when. The list of permission rules it also mentions is point 12b.
- **T3 Code:** `apps/web/src/components/chat/runtimeModeConfig.ts:38`: "msg(\"Full access\")".
- **Orca:** `native-chat-permission-mode-labels.ts:39`: "return t('components.native-chat.composer.permissionFullAccess', 'Full access')".

### "Which Claude Code features", point 7a: DM Bench gets its own set of permission modes, and each Harness Adapter maps them onto its Harness's modes

- **Class:** both.
- **T3 Code:** `apps/web/src/components/chat/runtimeModeConfig.ts:23`: "label: msg({ context: \"permission mode, agent asks before acting\" })`Supervised`,".
- **Orca:** `src/shared/agent-launch/permissions/agent-chat-permission-support.ts:12`: "modes: ['ask', 'accept-edits', 'auto', 'full-access']".

### "Which Claude Code features", point 7b: and the answers a Harness Request offers, such as "allow for this session"; no later than harness 2

- **Class:** both.
- **T3 Code:** `apps/web/src/components/chat/ComposerPendingApprovalActions.tsx:40`: "{ decision: \"acceptForSession\", label: msg(\"Always allow this session\") },".
- **Orca:** `src/main/claude/structured/journal/claude-structured-prompt-items.ts:21`: "{ id: 'allowForSession', label: 'Allow for this session', intent: 'allow_always' },".

### "Which Claude Code features", point 8a: rewind is built once and for every Harness

- **Class:** both.
- **T3 Code:** `apps/web/src/components/chat/ChatOverlayHosts.tsx:296`: "<T>Revert and keep changes</T>" (one dialog for every harness that supports rollback).
- **Orca:** `src/main/claude/structured/claude-structured-agent-definition.ts:16`: "rewind: true," (each harness declares it, one dialog serves all).

### "Which Claude Code features", point 8b: the files are restored from git snapshots DM Bench takes itself

- **Class:** both. They differ on limits DM Bench has not decided: T3 Code restores only in a folder no other thread shares; Orca also undoes your own edits.
- **T3 Code:** `apps/server/src/vcs/VcsDriver.ts:15`: "export const CHECKPOINT_REFS_PREFIX = \"refs/t3/orchestration-v2/checkpoints\";".
- **Orca:** `src/main/native-chat/checkpoints/git-checkpoint-env.ts:9`: "export const CHECKPOINT_REFS_PREFIX = 'refs/orca/checkpoints'".

### "Which Claude Code features", point 8c: Claude Code's file checkpointing stays unused, and slice 1 switches on nothing for rewind

- **Class:** both, for leaving Claude's checkpoints unused (nothing to quote: `rewindFiles` and `enableFileCheckpointing` appear nowhere in T3 Code's `apps/server/src` and `packages/*/src` or Orca's `src`, searched). "Nothing in slice 1" only says when.
- Note: both apps record the starting state of files before each turn; a DM Bench rewind built later would have no snapshot for earlier Turns (inferred).

### "Which Claude Code features", point 9a: Fork (`/branch`) is rebuilt, after slice 1

- **Class:** both.
- **T3 Code:** `docs/user/composer.md:175`: "`/fork` opens a new thread with the conversation through the last completed agent reply."
- **Orca:** `src/main/claude/structured/claude-structured-agent-definition.ts:17`: "fork: 'checkpoint',".

### "Which Claude Code features", point 9b: the side question (`/btw`) is rebuilt, its design left open

- **Class:** both.
- **T3 Code:** `docs/user/thread-sidebar.md:153`: "Send `/side <question>` or `/btw <question>`, or choose **Side chat**".
- **Orca:** `src/renderer/src/components/native-chat/composer/pickers/use-native-chat-side-chat-command.ts:31`: "'Ask a side question in a fork beside this chat'".

### "Which Claude Code features", point 10: automatic continue after a usage limit, after slice 1

- **Class:** both.
- **T3 Code:** `apps/server/src/orchestration-v2/usageLimitRecovery.ts:71`: "text: \"Continue where you left off.\",".
- **Orca:** `src/shared/native-chat/transcript/continuation/native-chat-usage-limit-cut.ts:16`: "'Continue where you left off. Retry with the same models you were using, including for subagents.'".

### "Which Claude Code features", point 11a: stopping a single background task, after slice 1

- **Class:** both. T3 Code stops a single subagent or workflow, not a single shell command.
- **T3 Code:** `apps/web/src/components/chat/ThreadRelationshipsControl.tsx:1185`: "<T>Stop subagent</T>".
- **Orca:** `src/shared/agent-status/presentation/background-tasks/background-task-copy.ts:12`: "stopTask: 'Stop {{value0}}',".

### "Which Claude Code features", point 13: a button that starts Claude Code's own sign-in, checked against ADR 0002

- **Class:** both.
- **T3 Code:** `apps/server/src/provider/ClaudeAuth.ts:246`: "const child = yield* spawnClaude([\"auth\", \"login\", `--${methodId}`], env, directory).pipe(".
- **Orca:** `src/shared/agent-session/lifecycle/launch/agent-session-setup-commands.ts:17`: "loginCommand: ['claude', 'auth', 'login'],".

### "Which Claude Code features", point 14: taking over a conversation started in the terminal

- **Class:** both.
- **T3 Code:** `docs/user/welcome-page.md:41`: "Conversations active in the last 30 days are imported so you can continue them in T3 Code."
- **Orca:** `src/renderer/src/components/native-chat/composer/pickers/use-native-chat-resume-command.ts:37`: "resume: t('components.native-chat.resumeCommand.description', 'Open Agent Session History'),".

### "Which Claude Code features", point 15a and 15b: a label of DM Bench's own on its Claude Code conversations (later; slice 1 keeps the SDK's)

- **Class:** both, for putting the app's own label. Neither app's code or notes say anything about the terminal's list; that is DM Bench's own purpose, and a probe comes first.
- **T3 Code:** `apps/server/src/provider/Drivers/ClaudeHome.ts:81`: "CLAUDE_CODE_ENTRYPOINT: \"t3-code\",".
- **Orca:** `src/shared/agent-launch/startup/claude-chat-entrypoint.ts:4`: "const ORCA_CLAUDE_CHAT_ENTRYPOINT = 'orca'".

### "Which Claude Code features", point 18: what a mod draws is waited for; a mod's hooks still run

- **Class:** both. Neither draws a mod's interface, and both stop the chat with an error when a mod waits for keyboard input in its terminal pane; DM Bench has no decision about that case.
- **T3 Code:** `apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:13465`: "message: `The Claude Code mod \"${focusedPlugin}\" is waiting for input in its terminal pane, which T3 Code cannot show. …`".
- **Orca:** `src/shared/agent-session/failures/agent-session-failure-copy.ts:150`: "'{{agent}} stopped because the \"{{plugin}}\" plugin is waiting for input in a terminal pane. …".

### "Which Claude Code features", point 19: the custom status line is left out

- **Class:** both.
- **T3 Code:** nothing to quote: `statusLine` appears nowhere in `apps/server/src` or `packages/*/src` (searched, tests and generated code excluded).
- **Orca:** not in chats; `docs/site/content/docs/agents/native-chat.mdx:164`: "everything the agent prints, including every status line." (said of the terminal). For terminals it does install a reporter of its own.

### "Which Claude Code features", point 20: no `/diff` of its own; a Turn's changes are in the session view

- **Class:** both (turn changes shown in both, no `/diff` command of their own found). Both also have a view of the whole folder's changes, which DM Bench leaves to the vision's Git history.
- **T3 Code:** `docs/user/diffs.md:9`: "**Turn changes**: Files edited, committed, or conflict-resolved by a specific turn".
- **Orca:** `docs/site/content/docs/agents/native-chat.mdx:114`: "Successful Claude and Codex edits can appear as a changed-file summary with line counts in the turn."

### "What a harness may change", point 8: what a Harness writes itself, as in the terminal, is allowed and not shown

- **Class:** both (no list or notice of those writes found in either).
- **T3 Code:** `docs/user/providers-pi.md:3`: "keeping Pi's models, auth, extensions, skills, and native session history".
- **Orca:** `src/main/pi/rpc/launch/rpc-launch.ts:137`: "/** Pi stores its own sessions; an explicit session file is shared with terminal resumes. */".
- Note: both apps also change some of those files themselves (see section 6).

### "What a harness may change", point 9a: Claude Code, Codex and Pi keep their own folders; DM Bench sets no `CLAUDE_CONFIG_DIR` or `CODEX_HOME`

- **Class:** both, for the user's default account. Both do set these variables for extra accounts or a path you choose, which DM Bench has no decision about.
- **T3 Code:** `apps/server/src/provider/Drivers/ClaudeHome.ts:44`: "if (homePath.length === 0) return resolvedBaseEnv;".
- **Orca:** `src/main/codex-accounts/runtime-home/routing/runtime-home-service-launch.ts:123`: "// Null leaves CODEX_HOME uninjected; refresh the retired mirror only for retained panes.".

### "What a harness may change", point 11b: an Adapter may pass the "no update check" switch to its own process; Antigravity gets it, Claude Code gets nothing

- **Class:** both.
- **T3 Code:** `apps/server/src/provider/antigravityAuthSupport.ts:257`: "AGY_CLI_DISABLE_AUTO_UPDATE: \"true\","; no such switch for Claude Code found (searched `DISABLE_AUTOUPDATER`).
- **Orca:** `src/main/antigravity/antigravity-acp-launch-spec.ts:131`: "env: { AGY_CLI_DISABLE_AUTO_UPDATE: 'true' },"; its Claude switch (`src/shared/agent-launch/startup/agent-startup-update-prompt.ts:14`) is used for terminal launches, and none was found for Claude chats.

### "What a harness may change", point 11c: the Harness Adapter reads the Harness's version at each start

- **Class:** both.
- **T3 Code:** `apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:16794`: "context.claudeCodeVersion = message.claude_code_version;".
- **Orca:** `src/main/claude/context-usage/claude-context-facts.ts:101`: "this.cliVersion = claudeText(message.claude_code_version)".

### "What a harness may change", point 11d: DM Bench never changes a Harness's update setting

- **Class:** both (no write of an update setting found in either).
- **T3 Code:** switches updating off only through the environment of the process: `apps/server/src/provider/antigravityAuthSupport.ts:257`: "AGY_CLI_DISABLE_AUTO_UPDATE: \"true\",".
- **Orca:** the same: `src/main/antigravity/antigravity-acp-launch-spec.ts:131`: "env: { AGY_CLI_DISABLE_AUTO_UPDATE: 'true' },".

### "What a harness may change", point 12a: DM Bench leaves `cleanupPeriodDays` (Claude Code's 30-day deletion setting) alone

- **Class:** both.
- **T3 Code:** nothing to quote: the text `cleanupPeriod` appears in no file of the clone (searched).
- **Orca:** the text appears only in a test fixture, `src/main/claude/__fixtures__/claude-hook-event-enums.json` (searched); no code writes it.

## 4. No decision to compare

- "What a harness may change", point 13 (one ADR, for point 7 only): about how decisions are recorded in this repo.
- "What a harness may change", point 14a (correction of an earlier record about what the Agent SDK loads by default): records a fact.

## 5. Corrections

1. **"Which Claude Code features", point 7:** "modes of DM Bench's own plus the answers a Harness Request offers, which is what both apps have, and he confirmed that reading. DM Bench still never answers a Harness Request by itself; the harness enforces." The first half matches the code. The second is true of neither app: T3 Code, `packages/provider-acp/src/server/adapter.ts:9162` and `:9165`: "if (disposition !== \"ask\") {" "? selectAutoApprovedPermissionOption(answerableParams)"; Orca, `src/main/claude/structured/permissions/claude-structured-inbound-control.ts:125-126`: "if (fullAccess && toolName && !needsUserAnswer(toolName, options)) {" "return Promise.resolve({ behavior: 'allow', …". (The sentence does not claim the apps do this, but it was confirmed in the same breath as "like t3code and orca".)
2. **Point 8:** "Cutting the conversation back is each harness's own". Both apps do more: for ACP harnesses they start a fresh conversation with the kept history (`docs/user/providers-acp.md:49` in T3 Code; `src/main/acp/session/acp-structured-agent-definitions.ts:35` in Orca: "// ACP has no stable rewind or goal methods: Orca rewinds into a fresh session."). The resolution's facts quote T3 Code's line but not Orca's.
3. **Facts, "Export, waited for and left out":** "Orca stops the conversation when a plugin waits for input in a terminal pane". T3 Code does the same, which the sentence leaves out: `apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:13465`: "message: `The Claude Code mod \"${focusedPlugin}\" is waiting for input in its terminal pane, which T3 Code cannot show. …`".
4. **ADR 0015, Considered Options:** "Orca ... writes its status hooks into `~/.claude/settings.json` by default without a question" and "by default it records a project as trusted". Both match the code. Completed by: Orca does ask before it writes some other harnesses' tool-server files (`McpServerAgentsGroup.tsx:111`: "Let Orca edit {{agent}}’s MCP file?").
5. **"What a harness may change", facts:** "For Claude Code it sets `hasTrustDialogAccepted: true` … for the folder and, where that differs, for its Git root". Matches. Completed by: it skips the Git root when that would trust the home folder, and writes under Claude Code's own lock (`claude-global-config-lock.ts:18-27`).
6. **"What a harness may change", facts:** "T3 Code: the scout found no write to a harness's settings, MCP or hook files." Holds for those files. T3 Code does write other harness files by itself: it restores Claude's memory notes on rewind (`ClaudeAdapter.ts:16093`) and renames Claude sessions (`ClaudeAdapter.ts:2354`: "subtype: \"rename_session\",").
7. **"What a harness may change", point 10:** the answer you got was that "the one cost is that Antigravity conversations made before such a move stay in Antigravity's old folder." That cost describes T3 Code's way only. Orca instead moves a conversation into its own folder and deletes the original (`antigravity-session-migration.ts:273`), and keeps the Google login shared with the terminal (`antigravity-chat-sign-in.ts:4`).

## 6. Not read, not found, unsure

**Rule used for "when" points.** Where a point only says when a feature is built, the class compares whether the apps have the feature. So "both" on such an entry (6b, 8c, 9, 10, 11a, 13, 14, 15) does not mean the apps follow DM Bench's order.

**Judgement calls**
- 6a (Claude's own modes against the apps' own mode names): could be read as "both".
- 11b (background-task pane): T3 Code's panel covers subagents and workflows only; could be "neither, solved differently".
- 5c: T3 Code states the path rule in code for another purpose; Orca reaches the same result because it sends everything it does not own.
- 19.5a and 19.6a: Orca's trust is a setting, not an answer you gave.
- 19.5c: T3 Code has no question at all, so "Orca only" could be read as "both".
- 19.12b: Orca does everything but name the setting.
- 19.14b: same behaviour in both apps, only T3 Code does not write the list out.

**Seen on the way, not tied to a point**
- Both apps change some of a Harness's conversation or memory files themselves: T3 Code restores Claude memory notes on rewind, renames sessions and rewrites copied transcripts for its background compaction (`ClaudeAdapter.ts:16093`, `:2354`, `:18057`); Orca renames Claude transcripts (`claude-provider-session-rename.ts`) and moves Antigravity conversations. ADR 0015 lists settings, tool-server, hook, skill and plugin files, not these.
- T3 Code lets the user's "Always allow" for a third-party tool be saved by Codex in its own config (inferred), which is a lasting write named by a click.

**Not read, or absence claims that are not fully firm**
- Nothing was run. Claims about what Claude Code or Codex do with what an app passes them come from their documents or source.
- Absence claims come from text searches in the folders named in each entry. A feature under an unexpected name could be missed. One earlier scout report missed that T3 Code handles mod panes, so the scouts' findings were treated as leads; the absences behind the "neither" entries were searched again.
- Not read: adapters other than Claude, Codex, ACP, Pi and Muse; mobile interfaces beyond searches; Orca's SSH and WSL write paths.
- The app behaviour for `/rewind` and `/status` rests on an earlier probe of 24 December, not repeated.

## Progress

- ADR 0015 + 19.7a (harness files change only when the user's action names the write): done (T3 Code only)
- 18.1a (a Turn stopped by a usage limit shows that and the reset time): done (both)
- 18.1b (nothing is sent by itself in slice 1): done (T3 Code only)
- 18.2a (background tasks and workflow runs show inside the Session): done (both)
- 18.2b (Stop ends the whole Turn): done (both)
- 18.3 (not signed in: say so and name the command): done (both)
- 18.4 (Harness Conversation id can be copied): done (Orca only)
- 18.5a (unknown /name is not sent; "Send as a message"): done (neither, solved differently)
- 18.5b (same check for every harness): done (neither, solved differently)
- 18.5c (second slash means ordinary message): done (both)
- 18.5d (typing the name of a DM Bench feature opens it): done (both)
- 18.6a (Claude Code's own permission mode switched in DM Bench): done (neither, solved differently)
- 18.6b (own modes and rule list not in slice 1): done (both)
- 18.7a (own set of permission modes, mapped by each adapter): done (both)
- 18.7b (request answers such as "allow for this session"; arrives with harness 2): done (both)
- 18.7c (DM Bench never answers a Harness Request by itself): done (neither, solved differently)
- 18.7d (the harness enforces): done (neither, solved differently)
- 18.8a (rewind built once for every harness): done (both)
- 18.8d (cutting the conversation back is each harness's own; none where it cannot): done (neither, solved differently)
- 18.8b (files restored from DM Bench's own git snapshots): done (both)
- 18.8c (Claude Code file checkpointing unused; nothing for rewind in slice 1): done (both)
- 18.9a (fork): done (both)
- 18.9b (side question /btw): done (both)
- 18.10 (automatic continue after a usage limit): done (both)
- 18.11a (stop a single background task): done (both)
- 18.11b (a pane of their own for background tasks): done (T3 Code only)
- 18.11c (browser of past workflow runs): done (neither, not in the apps)
- 18.12a (status view): done (neither, solved differently)
- 18.12b (view/editor of permission rules): done (neither, not in the apps)
- 18.12c (view/editor of hooks): done (neither, not in the apps)
- 18.12d (view/editor of memory): done (neither, not in the apps)
- 18.12e (view/editor of plugins): done (neither, not in the apps)
- 18.12f (view/editor of sandbox settings): done (neither, not in the apps)
- 18.12g (adding a folder to a Session): done (T3 Code only)
- 18.13 (button that starts Claude Code's own sign-in): done (both)
- 18.14 (taking over a terminal conversation): done (both)
- 18.15a (label "dm-bench" on Claude Code conversations): done (both)
- 18.15b (slice 1 keeps the SDK's label): done (both)
- 18.16 (export of a Session): done (neither, not in the apps)
- 18.17 (agent teams waited for): done (T3 Code only)
- 18.18 (what a mod draws waited for; hooks still run): done (both)
- 18.19 (custom status line left out): done (both)
- 18.20 (no /diff of its own): done (both)
- 19.1a (DM Bench asks Project Trust itself, once, when a folder becomes a Project): done (neither, solved differently)
- 19.1b (the question names the folder's files that can run code): done (neither, not in the apps)
- 19.1c (no harness starts before a yes): done (neither, solved differently)
- 19.2 ("No" means no Session; no reduced mode; asked again): done (neither, solved differently)
- 19.3 (asks even where the harness already trusts the folder): done (neither, not in the apps)
- 19.4 (asks once per Project; not again when files change): done (neither, not in the apps)
- 19.5a (trust kept in DM Bench's own data): done (Orca only)
- 19.5b (trust also recorded in the harness, ~/.claude.json): done (Orca only)
- 19.5c (a "no" is recorded in no harness): done (Orca only)
- 19.6a (one Project Trust holds for every harness; each adapter carries it): done (Orca only)
- 19.6b (Codex may record its own trust once the user has given it): done (Orca only)
- 19.6c (Pi gets its --approve flag): done (neither, solved differently)
- 19.7b (what DM Bench supplies goes in per conversation through start options): done (T3 Code only)
- 19.8 (what a harness writes itself is allowed and not shown): done (both)
- 19.9a (Claude Code, Codex and Pi folders stay where they are): done (both)
- 19.9b (Antigravity's folder stays where it is too): done (neither, solved differently)
- 19.10 (DM Bench stays out of Antigravity's sign-in): done (neither, solved differently)
- 19.11a (never updates a harness): done (neither, solved differently)
- 19.11d (never changes a harness's update setting): done (both)
- 19.11b (may pass "no update check" to the one process; Antigravity yes, Claude no): done (both)
- 19.11c (adapter reads the harness version at each start): done (both)
- 19.12a (leaves cleanupPeriodDays alone): done (both)
- 19.12b (when the conversation file is gone, says so and names the setting): done (neither, solved differently)
- 19.12c (later: own copy through the SDK's sessionStore): done (neither, solved differently)
- 19.13 (one ADR, for point 7 only): done (no decision to compare)
- 19.14a (correction of an earlier record): done (no decision to compare)
- 19.14b (Claude Code adapter names the setting sources itself): done (Orca only)
