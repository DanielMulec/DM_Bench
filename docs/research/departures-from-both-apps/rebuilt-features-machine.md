# Rebuilt Claude Code features, and what a Harness may change on your machine

T3 Code clone: `references/t3code`. Orca clone: `references/orca`. Everything about the two apps is read in their code or their notes. Nothing was run.

## 1. Count

(filled at the end)

## 2. The departures

### ADR 0015 and "What a harness may change on the user's machine", point 7: DM Bench never changes a Harness's own files by itself, only when your action names the write

- **DM Bench:** it writes to a Harness's settings, MCP (tool server), hook (script the Harness runs at set moments), skill or plugin files only as the direct result of something you did that names the write.
- **T3 Code:** I found no write to these files (read in code, search not exhaustive). `docs/user/tools.md:17`: "written into the agent's config don't, so the form asks for them again. T3 Code never changes those". "Always allow this session" stays in the session: `apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:5526`: "destination: \"session\",". One click passes a lasting choice to Codex, which then saves it itself (the saving is inferred): `apps/server/src/provider/CodexMcpElicitation.ts:357`: "...(persist ? { _meta: { persist } } : {}),".
- **Orca:** the opposite for hooks and trust, without asking. `src/shared/settings/default-global-settings.ts:264`: "agentStatusHooksEnabled: true," and `:266`: "agentWorkspaceTrustEnabled: true,". `src/main/claude/hook-service.ts:235`: "writeHooksJson(configPath, nextConfig)". For some harnesses' tool-server files it does ask first: `src/renderer/src/components/settings/mcp-servers/McpServerAgentsGroup.tsx:111`: "title: t('settings.mcpServers.fileAgent.title', 'Let Orca edit {{agent}}’s MCP file?', {".
- **Class:** T3 Code only. Orca installs hooks and records trust by default.
- **What forced it:** nothing recorded beyond the session's recommendation, which you confirmed ("The seven points sound good."). The ADR's reason: "such a write changes how the harness behaves everywhere, and DM Bench cannot take it back from the machines it has been shared to."
- **Following the apps would be:** they differ. In common: both keep a user's own tool-server entries as they are unless the user acts, and both let their own additions reach a Harness through launch options where the Harness allows it (inferred).

### "What a harness may change", point 7, second sentence: what DM Bench supplies goes in per Harness Conversation through its start options

- **DM Bench:** tool servers and the like are handed to one conversation when it starts, and nothing is installed into the Harness's files.
- **T3 Code:** the same way. `apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:3085`: "...(input.mcpServers === undefined ? {} : { mcpServers: input.mcpServers }),". For Pi it passes its own extension file on the command line: `packages/provider-pi/src/server/mcpInjection.ts:298`: "args.push(\"--extension\", input.extensionPath);".
- **Orca:** partly. Claude and Codex chats get tool servers at launch (`src/main/claude/structured/launch/claude-bot-session-options.ts:48`: "? { mcpServers: await claudeServerConfigs(tools.servers), mcpServersDelivery }"), but it also installs files into the Harness's own folders: hooks (`src/main/claude/hook-service.ts:235`) and, for Pi, extension files (`src/main/pi/managed-extensions/titlebar-extension-service.ts:118`: "mkdirSync(extensionsDir, { recursive: true })").
- **Class:** T3 Code only.
- **What forced it:** nothing recorded beyond the recommendation you confirmed. It follows from ADR 0015, whose consequence reads: "A feature another app builds by installing a hook or an MCP entry has to be built in DM Bench another way".
- **Following the apps would be:** they differ; both use start options for tool servers in Claude and Codex chats (inferred).

### "What a harness may change", point 1a: DM Bench asks its own Project Trust question, once, when a folder becomes a Project

- **DM Bench:** asks whether Harnesses may run what the folder itself brings along (hooks, tool servers).
- **T3 Code:** no such question found (read in code). Searched `apps` and `packages` for `hasTrustDialogAccepted`, `trust_level`, `trustedWorkspaces`, `do you trust`, `trust this folder`, `projectTrust`, `folderTrust`, `workspaceTrust`: nothing that asks. For one harness it answers yes by itself: `packages/provider-muse/src/server/sdk.ts:146`: "args.push(\"--trust-workspace\");". For Pi it leaves the matter to Pi and warns when Pi skipped a folder (`packages/provider-pi/src/server/mcpExtension.ts:349`: "Pi did not load project settings, extensions, skills, prompts, MCP servers or system prompt files for ${ctx.cwd} because the folder is not trusted. …").
- **Orca:** does not ask. By default it answers the Harness's own trust question for you. `src/shared/settings/default-global-settings.ts:266`: "agentWorkspaceTrustEnabled: true,". `src/renderer/src/components/settings/agents/behavior/agent-workspace-trust-copy.ts:16`: "'Agents launched by Orca skip the trust prompt and load project hooks and settings immediately. Turn off here or per repository to allow prompts. …'". You can switch this off globally or per repository ("Trust project" / "Let agents ask").
- **Class:** neither, solved differently. Orca trusts automatically with an opt-out; T3 Code leaves it to the Harness, which for Claude Code driven this way runs the folder's hooks unasked (Anthropic's page, not run).
- **What forced it:** nothing recorded beyond the recommendation you confirmed. The ticket's Question reports that Claude Code for Desktop asks such a question; the resolution does not give that as the reason.
- **Following the apps would be:** no trust question of DM Bench's own; a folder's hooks and tool servers run when a Harness starts there (inferred).

### "What a harness may change", point 1b: the trust question names the folder's files that can run code

- **DM Bench:** the question lists those files.
- **T3 Code:** nothing of this kind for Harness files (same search as point 1a). For its own worktree commands it does show the exact commands before running them: `docs/user/multi-repo-projects.md:82`: "T3 Code prompts you to approve the exact `create` and `remove` command strings on web/desktop before running them".
- **Orca:** no such list at trust time. A settings page lists a repository's tool servers read-only (`docs/site/content/docs/agents/mcp-servers.mdx:59`: "Under **From this repo's files**, the servers defined in the repository's own `.mcp.json` (or `.cursor/mcp.json`) are listed read-only"). For its own script file `orca.yaml` it has a dialog with "Don't run", "Run once", "Always trust" (`src/renderer/src/components/sidebar/workspace-creation/hook-trust/OrcaYamlTrustDialog.tsx:201`: "{t('worktree.setupTrust.alwaysTrust', 'Always trust')}").
- **Class:** neither, not in the apps.
- **What forced it:** nothing recorded beyond the recommendation you confirmed.
- **Following the apps would be:** no list of the folder's Harness files (inferred).

### "What a harness may change", point 1c: no Harness starts in a Project folder before a yes

- **DM Bench:** without Project Trust nothing is started there.
- **T3 Code:** nothing holds a Harness back for trust (same search as point 1a).
- **Orca:** nothing holds it back either; with trust pre-writing switched off it just skips the write. `src/main/claude/structured/launch/claude-structured-workspace-trust.ts:58`: "if (!shouldPreTrustAgentWorkspace(settings?.agentWorkspaceTrustEnabled, repoDecision)) {" followed by "return".
- **Class:** neither, solved differently.
- **What forced it:** nothing recorded beyond the recommendation you confirmed. The Question reports that Claude Code for Desktop starts nothing of the folder while its dialog is open.
- **Following the apps would be:** a Harness starts as soon as you send a message (inferred).

### "What a harness may change", point 2: "No" means no Session in that Project, the question comes again next time, and there is no reduced mode

- **DM Bench:** a no blocks the Project until a later yes.
- **T3 Code:** has no question, so no "no" (same search as point 1a).
- **Orca:** the nearest thing is the choice "Let agents ask" (`src/renderer/src/components/agent-workspace-trust/agent-workspace-trust-decision-copy.ts:8`). The agent still starts; Orca only stops writing the trust entry (`src/shared/agent-launch/permissions/agent-workspace-trust-decision.ts:22`: "return globalEnabled !== false && repoDecision !== 'agent-asks'"). For terminal agents the Harness's own question then appears; a chat driven through Claude's program library has none (inferred).
- **Class:** neither, solved differently.
- **What forced it:** nothing recorded beyond the recommendation you confirmed.
- **Following the apps would be:** declining trust never blocks a Session (inferred).

### "What a harness may change", point 3: DM Bench asks once even where the Harness already trusts the folder

- **DM Bench:** its own question never depends on reading the Harness's file.
- **T3 Code:** asks nothing.
- **Orca:** asks nothing. It does read Claude's file, and writes only if the entry is missing: `src/main/claude/configuration/claude-folder-trust-file.ts:56-60`, "const alreadyTrusted = folderKeys.every((key) => {" … "return isPlainRecord(entry) && entry.hasTrustDialogAccepted === true".
- **Class:** neither, not in the apps.
- **What forced it:** nothing recorded. The point's own reason: "It is one click, and DM Bench's rule then never depends on reading a harness's file."
- **Following the apps would be:** no question in either case (inferred).

### "What a harness may change", point 4: DM Bench asks once per Project and not again when the folder's files change

- **DM Bench:** one answer holds; a second question is on the later list.
- **T3 Code:** no trust question. For its own worktree commands it does ask again after a change: `docs/user/multi-repo-projects.md:82`: "Approvals are stored per environment and invalidated if the command string in `t3.json` changes."
- **Orca:** no trust question for Harness files; the written trust just stays (`agent-workspace-trust-copy.ts:16`: "Existing trust stays in place."). For its own `orca.yaml` scripts it remembers approvals by a fingerprint of the content (`src/renderer/src/lib/workspace/creation/setup/workspace-setup-trust.ts:71`: "const hashes = approvedOrcaHookContentHashes(state.trustedOrcaHooks, repoId, 'setup')"), so a changed script is asked about again (inferred from that).
- **Class:** neither, not in the apps. Both do re-ask for their own project scripts, which is a different thing from Harness files.
- **What forced it:** nothing recorded beyond the recommendation you confirmed. The resolution notes that a sentence put to you with this question was not supported by the pages read (it said Claude Code in the terminal "asks again only for a new `.mcp.json` server").
- **Following the apps would be:** no question for Harness files at all (inferred).

### "What a harness may change", point 5a: a Project Trust is kept in DM Bench's own data

- **DM Bench:** DM Bench stores the answer itself.
- **T3 Code:** stores no trust decision for a project (same search as point 1a).
- **Orca:** stores a per-repository choice in its own data, set in settings and not asked: `src/shared/rpc-contract/projects/repo-update-params.ts:88`: "agentWorkspaceTrust: z.enum(['pre-trust', 'agent-asks']).optional(),". With nothing chosen, the repository counts as trusted.
- **Class:** Orca only. Judgement call: Orca's stored value is a preference, not a recorded answer to a question.
- **What forced it:** nothing recorded beyond the recommendation you confirmed.
- **Following the apps would be:** they differ; T3 Code keeps nothing and Orca keeps an opt-out (inferred).

### "What a harness may change", point 5b: a yes is also recorded in the Harness (for Claude Code in `~/.claude.json`)

- **DM Bench:** writes `hasTrustDialogAccepted` for the folder, after a probe.
- **T3 Code:** writes nothing of the kind; `hasTrustDialogAccepted` and `trust_level` appear nowhere under `apps` or `packages` (searched). Codex may write its own trust when T3 starts a thread, depending on your Codex settings (read in Codex's source, `references/codex/codex-rs/app-server/src/request_processors/thread_processor.rs:1670-1682`, not T3's code).
- **Orca:** writes it, without asking. `src/main/claude/configuration/claude-folder-trust-file.ts:62`: "? { ...entry, hasTrustDialogAccepted: true }". The hard part it built: it takes Claude Code's own lock file (`claude-global-config-lock.ts:22`: "lockfilePath: `${configFile}.lock`,"), reads again under the lock, swaps in a new file in one step and keeps the file's permissions. For a subfolder of a Git repository it also trusts the repository root (`src/main/agent-launch/trust/execution-host-workspace-trust.ts:118`: "const gitRoot = await resolveClaudeGitTrustRoot(storedPath)").
- **Class:** Orca only. T3 Code leaves the Harness's file alone.
- **What forced it:** nothing recorded beyond the recommendation you confirmed. The point's reason: "Without the entry Claude Code does not use the folder's own allow rules, so a Project would behave differently from the terminal."
- **Following the apps would be:** they differ: write it by default (Orca) or never (T3 Code) (inferred).

### "What a harness may change", point 5c: a "no" is recorded in no Harness

- **DM Bench:** declining writes nothing into any Harness.
- **T3 Code:** has no question and writes no trust entry either way, so there is no "no" to handle.
- **Orca:** with "Let agents ask" it returns before writing anything (`src/main/claude/structured/launch/claude-structured-workspace-trust.ts:58-59`). It does not write an "untrusted" entry into your files.
- **Class:** Orca only. T3 Code has nothing to compare; in effect neither app ever records a "no".
- **What forced it:** nothing recorded beyond the recommendation you confirmed.
- **Following the apps would be:** no "no" is written anywhere (inferred).

### "What a harness may change", point 6a: one Project Trust holds for every Harness, and each Harness Adapter carries it into its Harness

- **DM Bench:** one answer per Project, for all Harnesses.
- **T3 Code:** no shared trust; each harness is handled on its own (Muse is trusted automatically, `packages/provider-muse/src/server/sdk.ts:146`; Pi is left to Pi, `mcpExtension.ts:349`).
- **Orca:** one setting and one per-repository choice for all harnesses it has a trust writer for (`src/shared/agent-launch/permissions/agent-workspace-trust-decision.ts:22`: "return globalEnabled !== false && repoDecision !== 'agent-asks'"; the writers are chosen per harness in `src/shared/agent-launch/catalog/tui-agent-config.ts`, field `preflightTrust`, lines 26-299). Pi has no writer.
- **Class:** Orca only. Judgement call: Orca's single thing is a setting, not an answer you gave.
- **What forced it:** nothing recorded beyond the recommendation you confirmed.
- **Following the apps would be:** they differ (inferred).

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
- **Following the apps would be:** DM Bench offers Antigravity's sign-in in its own interface, and ADR 0002 changes for Antigravity (inferred). T3 Code's code notes that some `agy` versions keep Google sign-ins "in one OS keyring entry for every profile" (`antigravityAuthSupport.ts:244-245`), which is part of what a private sign-in has to work around.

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
- **What forced it:** an earlier decision: slice 1 has no Handoff ("Vertical slice 1 has no Handoff, so a Session whose Claude Code conversation file is gone stays readable and cannot be continued"). Naming the setting has nothing recorded beyond the recommendation you confirmed.
- **Following the apps would be:** they differ: carry on in a fresh conversation (T3 Code) or say it is gone and offer a new chat (Orca) (inferred).

### "What a harness may change", point 12c: later, DM Bench keeps its own copy of the Claude conversation through the Agent SDK's `sessionStore` option

- **DM Bench:** on the list for after slice 1: a second copy of Claude Code's own conversation data, so it can be continued after the file is deleted.
- **T3 Code:** keeps no copy of Claude's file for this; `sessionStore` not found in `apps/server/src` or `packages/*/src` (searched, tests excluded). It hands its own record's history to a fresh conversation instead (point 12b). The same ticket's Handoff (ADR 0013) is the DM Bench counterpart of that.
- **Orca:** uses `sessionStore` only as an adapter to rename and fork conversations (`src/main/claude/transcripts/claude-provider-session-rename.ts:18`: "sessionStore: {"), not to keep a copy.
- **Class:** neither, solved differently.
- **What forced it:** nothing recorded beyond the recommendation you confirmed.
- **Following the apps would be:** no copy of the Harness's conversation; after deletion either a new conversation fed from the app's own record or a fresh chat (inferred).

### "What a harness may change", point 14b: the Claude Code Harness Adapter names the setting sources itself (user, project, local)

- **DM Bench:** states explicitly which settings files Claude Code loads, though leaving it out would load the same.
- **T3 Code:** leaves it out for chats, so the SDK's default applies. The only `settingSources` in the chat adapter is in a read of the settings, not the start of a chat: `apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:6983`: "settingSources: customHome ? [\"project\", \"local\"] : [\"user\", \"project\", \"local\"],".
- **Orca:** names them. `src/main/claude/structured/launch/claude-discovery-options.ts:6`: "export const CLAUDE_DEFAULT_SETTING_SOURCES = ['user', 'project', 'local'] as const".
- **Class:** Orca only. The result is the same in both apps; only the way of writing it differs.
- **What forced it:** an earlier decision: point 5 of "The contract between DM Bench and a harness" (your own setup loads as in the terminal). Naming them explicitly has no recorded reason.
- **Following the apps would be:** they differ only in wording; both load all three (inferred).

<!--DEP-->

## 3. Follows both apps

### "What a harness may change", point 8: what a Harness writes itself, as in the terminal, is allowed and not shown

- **Class:** both (no list or notice of those writes found in either).
- **T3 Code:** `docs/user/providers-pi.md:3`: "keeping Pi's models, auth, extensions, skills, and native session history".
- **Orca:** `src/main/pi/rpc/launch/rpc-launch.ts:137`: "/** Pi stores its own sessions; an explicit session file is shared with terminal resumes. */".
- Note: both apps also change some of those files themselves (see section 6).

### "What a harness may change", point 9a: Claude Code, Codex and Pi keep their own folders; DM Bench sets no `CLAUDE_CONFIG_DIR` or `CODEX_HOME`

- **Class:** both, for the user's default account. Both do set these variables for extra accounts or a path you choose, which DM Bench has no decision about.
- **T3 Code:** `apps/server/src/provider/Drivers/ClaudeHome.ts:44`: "if (homePath.length === 0) return resolvedBaseEnv;".
- **Orca:** `src/main/codex-accounts/runtime-home/routing/runtime-home-service-launch.ts:123`: "// Null leaves CODEX_HOME uninjected; refresh the retired mirror only for retained panes.".

### "What a harness may change", point 11d: DM Bench never changes a Harness's update setting

- **Class:** both (no write of an update setting found in either).
- **T3 Code:** switches updating off only through the environment of the process: `apps/server/src/provider/antigravityAuthSupport.ts:257`: "AGY_CLI_DISABLE_AUTO_UPDATE: \"true\",".
- **Orca:** the same: `src/main/antigravity/antigravity-acp-launch-spec.ts:131`: "env: { AGY_CLI_DISABLE_AUTO_UPDATE: 'true' },".

### "What a harness may change", point 11b: an Adapter may pass the "no update check" switch to its own process; Antigravity gets it, Claude Code gets nothing

- **Class:** both.
- **T3 Code:** `apps/server/src/provider/antigravityAuthSupport.ts:257`: "AGY_CLI_DISABLE_AUTO_UPDATE: \"true\","; no such switch for Claude Code found (searched `DISABLE_AUTOUPDATER`).
- **Orca:** `src/main/antigravity/antigravity-acp-launch-spec.ts:131`: "env: { AGY_CLI_DISABLE_AUTO_UPDATE: 'true' },"; its Claude switch (`src/shared/agent-launch/startup/agent-startup-update-prompt.ts:14`) is used for terminal launches, and none was found for Claude chats.

### "What a harness may change", point 11c: the Harness Adapter reads the Harness's version at each start

- **Class:** both.
- **T3 Code:** `apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:16794`: "context.claudeCodeVersion = message.claude_code_version;".
- **Orca:** `src/main/claude/context-usage/claude-context-facts.ts:101`: "this.cliVersion = claudeText(message.claude_code_version)".

### "What a harness may change", point 12a: DM Bench leaves `cleanupPeriodDays` (Claude Code's 30-day deletion setting) alone

- **Class:** both.
- **T3 Code:** nothing to quote: the text `cleanupPeriod` appears in no file of the clone (searched).
- **Orca:** the text appears only in a test fixture, `src/main/claude/__fixtures__/claude-hook-event-enums.json` (searched); no code writes it.

<!--BOTH-->

## 4. No decision to compare

- "What a harness may change", point 13 (one ADR, for point 7 only): about how decisions are recorded in this repo.
- "What a harness may change", point 14a (correction of an earlier record about what the Agent SDK loads by default): records a fact.

<!--NODEC-->

## 5. Corrections

(filled as found)

## 6. Not read, not found, unsure

(filled as found)

## Progress

- ADR 0015 + 19.7a (harness files change only when the user's action names the write): done (T3 Code only)
- 18.1a (a Turn stopped by a usage limit shows that and the reset time): open
- 18.1b (nothing is sent by itself in slice 1): open
- 18.2a (background tasks and workflow runs show inside the Session): open
- 18.2b (Stop ends the whole Turn): open
- 18.3 (not signed in: say so and name the command): open
- 18.4 (Harness Conversation id can be copied): open
- 18.5a (unknown /name is not sent; "Send as a message"): open
- 18.5b (same check for every harness): open
- 18.5c (second slash means ordinary message): open
- 18.5d (typing the name of a DM Bench feature opens it): open
- 18.6a (Claude Code's own permission mode switched in DM Bench): open
- 18.6b (own modes and rule list not in slice 1): open
- 18.7a (own set of permission modes, mapped by each adapter): open
- 18.7b (request answers such as "allow for this session"; arrives with harness 2): open
- 18.7c (DM Bench never answers a Harness Request by itself): open
- 18.7d (the harness enforces): open
- 18.8a (rewind built once for every harness): open
- 18.8b (files restored from DM Bench's own git snapshots): open
- 18.8c (Claude Code file checkpointing unused; nothing for rewind in slice 1): open
- 18.9a (fork): open
- 18.9b (side question /btw): open
- 18.10 (automatic continue after a usage limit): open
- 18.11a (stop a single background task): open
- 18.11b (a pane of their own for background tasks): open
- 18.11c (browser of past workflow runs): open
- 18.12a (status view): open
- 18.12b (view/editor of permission rules): open
- 18.12c (view/editor of hooks): open
- 18.12d (view/editor of memory): open
- 18.12e (view/editor of plugins): open
- 18.12f (view/editor of sandbox settings): open
- 18.12g (adding a folder to a Session): open
- 18.13 (button that starts Claude Code's own sign-in): open
- 18.14 (taking over a terminal conversation): open
- 18.15a (label "dm-bench" on Claude Code conversations): open
- 18.15b (slice 1 keeps the SDK's label): open
- 18.16 (export of a Session): open
- 18.17 (agent teams waited for): open
- 18.18 (what a mod draws waited for; hooks still run): open
- 18.19 (custom status line left out): open
- 18.20 (no /diff of its own): open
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
