# T3 Code and Claude Code's terminal-only features

T3 Code 0.1.17, commit `fa1b6d7f`. **Everything here is read in the source, none of it run.** Paths are relative to `references/t3code`. "Inferred" marks my own conclusion where no line says it.

The earlier probe is `references/snapshots/2026-12-24/missing-feature-display-t3code/report.md`, called "the earlier report" below. It did run the app (0.1.15) for some things.

**Search scope for every "Not found":** `apps/server/src`, `apps/web/src`, `apps/mobile/src`, `packages/`, `docs/`, using `rg -i`. I left out tests, testkit fixtures, generated code, translation files and JSON. Some search terms ran over fewer of these folders; the sections say so where it matters. The main "Not found" terms were also run over `apps/desktop/src`, with no hit.

## 1. /status

**Verdict: Own version, in scattered pieces. I found no single status panel.**

- Claude Code version: on the Claude card in Settings → Providers. `apps/web/src/components/settings/ProviderInstanceCard.tsx:856` `<code …>{versionLabel}</code>`
- Account: same card. `ProviderInstanceCard.tsx:878` `Authenticated as{" "}` and `:884` `{authLabel ? <span>· {authLabel}</span> : null}`
- The account data comes from the Agent SDK's `initializationResult()`. `apps/server/src/provider/ClaudeProvider.ts:673` `const init = await q.initializationResult();` and `:734` `email: account?.email,`
- Model: the composer's model picker (see the earlier report).
- Permission mode: the composer's Permissions control, with T3's own names. `apps/web/src/components/chat/runtimeModeConfig.ts:23` `Supervised`, `:28` `"Auto-accept edits"`, `:33` `Auto`, `:38` `"Full access"`
- Conversation id: the thread menu copies a "Thread ID". `apps/web/src/components/threadActionMenu.logic.ts:302` `{ id: "copy-thread-id", label: resolve(msg("Thread ID")), … }`
  - Inferred: this is T3's id, not Claude Code's. Claude's session id is a separate random id (`apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:2583` `allocateSessionId: random.uuidV4(),`). A search of `apps/web/src` for `nativeThreadRef|nativeThreadId|Session ID` found no display of it outside tests.
- MCP servers: Settings → Tools. `apps/web/src/components/settings/ToolsSettingsPanel.tsx:1058` `title={gt\`Found in your agents\`}` and `:186` `title={gt\`Needs attention\`}`
  - For Claude, "Found in your agents" reads `.claude.json`. `apps/server/src/mcp/AgentMcpServers.ts:290` `claudeFiles.push(path.join(folder, ".claude.json"));`
  - `docs/user/tools.md:14` "**Found in your agents** lists the servers Claude, Codex, …" It reads config files; it is not the live state of one conversation (inferred).
- Harnesses: the card, picker and Tools page are shared by all harnesses (inferred).
- A typed `/status` goes to Claude Code (see the earlier report).

## 2. /permissions

**Verdict: Not found. I found nothing that lists or edits Claude Code's allow, ask and deny rules.**

What does exist, short of that:

- A mode per thread: Supervised, Auto-accept edits, Auto, Full access (`apps/web/src/components/chat/runtimeModeConfig.ts:23-38`, quoted in feature 1).
- On an approval request, a button that adds a rule for this session only. `apps/web/src/components/chat/ComposerPendingApprovalActions.tsx:40` `{ decision: "acceptForSession", label: msg("Always allow this session") }`
  - It is built on the SDK's `updatedPermissions`. `apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:5495` `updatedPermissions: toSessionPermissionUpdates(` and `:5526` `destination: "session",`
- When Full access still asks because of the user's own ask rule, T3 says so, without showing the rule. `packages/client-runtime/src/state/threadRequests.ts:329` "Full access skips approvals, but an ask rule in the agent's own settings matches this action, so it still asks. Remove or narrow that rule…"
- The session button and modes are shared with other harnesses (inferred from the shared components).

Searched: `permissions\.(allow|ask|deny)`, `permission rules?`, `allow rules?`, `deny rules?`, `ask rules?`. The hits are internal handling and that one message, no screen.

## 3. /hooks

**Verdict: Not found.**

- The only Claude hook handling I saw is T3's own. It turns hooks off in its health check: `apps/server/src/provider/ClaudeProvider.ts:283` `const CLAUDE_CAPABILITIES_PROBE_SETTINGS = { disableAllHooks: true };`
- It also adds its own `SubagentStart` and `Stop` hooks to conversations. `apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:3131` `…{ Stop: [{ hooks: [input.onStop] }] }),` Those are not the user's configured hooks.
- "Hooks" elsewhere in the app are git push hooks and webhooks, not this.

Searched: `PreToolUse`, `PostToolUse`, `includeHookEvents`, `claude… hooks`, `/hooks` in all folders; `hook_started`, `disableAllHooks`, `SessionStart` in `apps/server/src` and `packages/`.

## 4. /memory

**Verdict: Not found. I found no screen for instruction files or Claude's saved memory.**

Partial things:

- A project's `CLAUDE.md` or `AGENTS.md` is an ordinary file in T3's file viewer, so it can be edited there (inferred). `docs/user/diffs.md:20` "Open files from agent file links, the file picker, or the Diff pane to read or edit them"
- Files outside the workspace, such as those in `~/.claude`, open read-only. `docs/user/diffs.md:25` "Files outside the workspace open read-only."
- Rewind undoes memory notes that the removed turns wrote (Claude only). `apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:16059` "…notes removed turns wrote would outlive the rewind; undo the ones nobody changed since." It is called at `:19081` `yield* undoRemovedAutoMemoryWrites({`
  - It reads Claude's transcript and writes under `projects/<project>/memory`: `:16075` `folder === "memory" &&`
  - Note that `docs/user/composer.md:101` says rewind "cannot undo … separate provider memory". The code and the doc differ.

Searched: `autoMemory`, `memory_recall`, `MEMORY\.md`, `instruction files?`, `CLAUDE\.md`, `AGENTS\.md`. The server does read the repository's `AGENTS.md` and `CLAUDE.md` in `apps/server/src/git/GitManager.ts:1262` and `:1271`, to write git text, not to show them.

## 5. /resume (earlier conversations, including terminal ones)

**Verdict: Own version, as an import of projects and their conversations. I found no picker that resumes one chosen Claude session.**

- Where: the Welcome page, and Settings → Projects. `apps/web/src/components/settings/ProjectsSettings.tsx:145` ``const title = gt`Import projects and their threads`;``
- It reads Claude Code's own transcript files, `<Claude folder>/projects`. `apps/server/src/project/AgentSessionScanner.ts:1782` `return path.join(homeDir, ".claude");` and `:1787` `const projectsDir = path.join(homePath, "projects");`
- I saw no filter on how a session was started, so terminal sessions are included (inferred; a search for `entrypoint` in `apps/server/src/project` found nothing).
- Continuing an imported thread resumes the same Claude session id. `apps/server/src/project/AgentSessionImporter.ts:284` `? { threadId, resume: thread.providerSessionId }`
- Limits:
  - `docs/user/welcome-page.md:41` "Conversations active in the last 30 days are imported so you can continue them in T3 Code."
  - `docs/user/welcome-page.md:47` "Keeps the first user prompt and the most recent visible user/assistant messages (up to 200 messages total), omitting tool activity and attachments."
  - `apps/server/src/project/AgentSessionScanner.ts:102` `const MAX_IMPORT_TRANSCRIPTS = 100;`
- T3's own earlier threads are simply in its sidebar.
- Harnesses: Claude, Codex and Pi only. `packages/contracts/src/agentSessions.ts:5` `Schema.Literals(["claudeAgent", "codex", "pi"])`

## 6. /rewind

**Verdict: Own version. Conversation alone, or conversation and files. I found no "files only" choice.**

- Where: "Edit from here" under a sent message (see the earlier report). Then a dialog: `apps/web/src/components/chat/ChatOverlayHosts.tsx:292` `Revert files too` and `:296` `Revert and keep changes`
- `docs/user/composer.md:98` "**Revert and keep changes**: Rewinds the conversation only."
- **Files are taken back through T3's own git snapshots**, not the SDK's file rewind. A search of `apps/server/src` for `rewindFiles|enableFileCheckpointing` found nothing.
  - `apps/server/src/vcs/VcsDriver.ts:15` `CHECKPOINT_REFS_PREFIX = "refs/t3/orchestration-v2/checkpoints";`
  - `apps/server/src/vcs/GitVcsDriver.ts:2730` `args: [...durableWrite, "update-ref", input.checkpointRef, commitOid],`
  - `apps/server/src/orchestration-v2/CheckpointRollbackService.ts:506` `yield* checkpoints.restore({ targets: restoreTargets, … });`
- Restoring files is limited. `docs/user/composer.md:99` "…(including your own edits). Only available for worktree threads when no other thread or active session shares that directory."
  - `apps/server/src/orchestration-v2/CheckpointRestoreSafety.ts:22` "File restore requires an isolated worktree. This workspace may contain changes from another thread or a side chat."
- **Conversation is taken back** by resuming Claude's session at an earlier message (SDK `resumeSessionAt`). `apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:16279` `const resumeSessionAt = yield* getNativeConversationHeadId(…)` and `:3055` `…{ resumeSessionAt: input.resumeSessionAt }`
- Claude's memory notes from removed turns are undone too (feature 4).
- Harnesses: all that support rollback; the earlier report found one (Muse Code) that does not.

## 7. /login

**Verdict: Own version.**

- Where: Set up on the Welcome page (`docs/user/providers-claude.md:7` "Click **Set up** next to Claude Code on the Welcome page"), or Settings → Providers → Claude, "Account" section. `apps/web/src/components/settings/ProviderAuthenticationSection.tsx:183` ``title={gt`Account`}``, `:336` ``gt`Sign in` ``, `:354` `Sign out`
- Built on the `claude` program, not the SDK:
  - `apps/server/src/provider/ClaudeAuth.ts:246` `spawnClaude(["auth", "login", \`--${methodId}\`], …)`
  - `ClaudeAuth.ts:159` `runAuthCommand(["auth", "status", "--json"])`
  - `ClaudeAuth.ts:365` `runAuthCommand(["auth", "logout"])`
- Methods: `ClaudeAuth.ts:29` "Claude subscription", `:35` "Anthropic Console", `:41` "Single sign-on"
- `ClaudeAuth.ts:23` "T3 Code never reads, stores, or sends Claude's credentials"
- Several accounts: one Claude instance per config folder. `docs/user/providers-claude.md:16` "Isolate separate Claude accounts or router presets with distinct `CLAUDE_CONFIG_DIR` directories"
- Signed out in the middle of a conversation: a message pointing to settings. `apps/server/src/provider/Drivers/ClaudeHome.ts:194` "Claude could not authenticate. Sign in to Claude Code in this provider's settings, or run `claude auth login`…, then start a new thread."
- Harnesses: the Account section is shared; the `claude auth` commands are Claude's.

## 8. /add-dir

**Verdict: Own version, set per project rather than per conversation.**

- Where: "Add folder" in Settings → Projects → Repositories. `apps/web/src/components/settings/ProjectRepositoriesSettings.tsx:156` `Add folder`
- `docs/user/multi-repo-projects.md:15` "**Add external folders**: Use **Add folder** in **Settings → Projects → Repositories** (web/desktop), … or run `t3 project add <path> --track <folder>`."
- Built on the SDK option `additionalDirectories`. `apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:3140` `const additionalDirectories = [` and `:3142` `...(input.workspace?.extraRoots ?? []),`
- A running conversation gets the new folder when Claude is restarted for it. `ClaudeAdapter.ts:4545` "Folders are fixed when a query starts, so a changed list needs a new one." Inferred: this happens on the next message.
- Also: `--add-dir` written in the instance's "Launch arguments" is honoured. `ClaudeAdapter.ts:3144` `...claudeLaunchArgDirectories(input.settings?.launchArgs),`
- Harnesses: not Claude only; Codex uses the same folders (`apps/server/src/orchestration-v2/Adapters/CodexAdapter.ts:920`). I did not check all others.

## 9. /branch

**Verdict: Own version.**

- Where: "Fork from this response" (`apps/web/src/components/chat/TimelineAssistantRows.tsx:237`), and the command `/fork`.
- `docs/user/composer.md:175` "`/fork` opens a new thread with the conversation through the last completed agent reply."
- Built on the SDK's `forkSession`, up to a chosen message. `apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:19173` `const forked = yield* queryRunner.forkSession({` and `apps/server/src/claudeHistoryWorker.ts:33` `await forkSession(sessionId, options)`
- If Claude's own fork fails, T3 starts fresh and hands over the history itself. `apps/server/src/orchestration-v2/ProviderTurnStartService.ts:2580` "…start fresh with portable history."
- Harnesses: all; those without a native fork get the hand-over. `packages/client-runtime/src/state/threadWorkflows.ts:347` `return canForkNatively || capabilities.context.supportsFullThreadHandoff;`

## 10. /btw

**Verdict: Own version, called "side chat". `/side` and `/btw` are the same thing.**

What the code adds beyond the earlier report:

- What it does: opens a second thread in the right panel, forked from the current one. `docs/user/thread-sidebar.md:151` "A side chat starts with the parent thread's context, folder, model, and permissions while the parent keeps working."
- Ways in: `docs/user/thread-sidebar.md:153` "Send `/side <question>` or `/btw <question>`, or choose **Side chat** from the right panel's **+** menu." `:154` also "**Ask in side chat**" on selected text.
- One parser for both: `packages/shared/src/composerTrigger.ts:262` `export function parseSideChatCommand(…)`
- Built on T3's own thread fork, not on Claude Code's `/btw`. `apps/web/src/components/chat/useSideChat.ts:132` `const fork = await forkSideChat({`. It then uses the same fork path as feature 9 (inferred: `forkSession` for Claude, or the history hand-over).
- While the parent is working, T3 adds a summary of its recent activity and an instruction. `apps/server/src/orchestration-v2/ContextHandoffService.ts:359` "You are in a side chat beside the main thread. … Answer the user's questions; do not continue or redo the main thread's task."
- **Differs from "answer does not enter the conversation":** the side chat is a real, kept conversation with the parent's permissions. The answer reaches the parent only if the user sends it there: `docs/user/thread-sidebar.md:157` "Click **Add to chat** in the side chat, or `@`-mention its title".
- Not offered in every place: `apps/web/src/components/ChatView.tsx:3534` "Side chats start after the first message."
- Harnesses: all (inferred; the gate is a server capability, not a harness name: `ChatView.tsx:3502` `serverConfig?.environment.capabilities.sideChats === true;`).

## 11. /diff

**Verdict: Own version.**

- Where: the Diff pane in the right panel. Sources: `docs/user/diffs.md:9` "**Turn changes**", `:10` "**Uncommitted**", `:11` "**Changes**", and Commits.
- `docs/user/diffs.md:9` "Files edited, committed, or conflict-resolved by a specific turn"
- Built on git and T3's snapshots (`apps/server/src/vcs/VcsDriver.ts:15`, quoted in feature 6), not on Claude's messages.
- Needs a repository: `apps/web/src/components/DiffPanel.tsx:1958` "Turn diffs are unavailable because this project is not a git repository."
- Harnesses: all (inferred, since it is built on git).

## 12. /export

**Verdict: Not found. No export of a whole conversation.**

- `docs/user/thread-migration.md:16` "T3 Code does not have a whole-thread export command. Before a major server update, stop the server and back up your `userdata` directory"
- What exists is copying one message. `apps/web/src/components/chat/MessageCopyButton.tsx:31` ``labelProp ?? gt`Copy message`; `` There is also "Copy as Markdown" for tables, and "Copy thread", which copies a link, not the text (`docs/user/prompt-links.md:43` "**Copy thread** copies a link").

Searched: `export (thread|conversation|chat|transcript|session)`, `exportThread`, `threadExport`, `copy (conversation|transcript)`, `download (thread|conversation|transcript)`, `Copy as Markdown`.

## 13. /plugin

**Verdict: Not found. No install, on/off switch or marketplace screen.**

What exists:

- T3 reads the installed plugins so their skills can be offered. `apps/server/src/provider/Drivers/ClaudeSkills.ts:678` `.readFileString(path.join(pluginsPath, "installed_plugins.json"))` and `:696` `known_marketplaces.json`
- `docs/user/providers-claude.md:49` "**Skills**: Loaded from … and enabled Claude plugins (e.g. `plugin:review`). Invoke via `$`."
- `--plugin-dir` in "Launch arguments" is passed to the SDK. `apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:3137` `plugins: pluginDirectories.map((path) => ({ type: "local" as const, path })) }`
- After changing plugins elsewhere: "Restart agent session" (`apps/web/src/components/CommandPalette.tsx:1904`).

Searched: `marketplace`, `plugin (install|uninstall|enable|disable)`, `claude plugin`, `/plugin`; `plugins` in `apps/web/src`.

## 14. /sandbox

**Verdict: Not found.**

- The Claude settings T3 offers are these only: `packages/contracts/src/settings.ts:970` `order: ["binaryPath", "homePath", "autoCompactWindow", "idleCompaction", "launchArgs"],`
- "Sandbox" in T3's Claude adapter is T3's own policy, translated into a permission mode (`apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:4264` `function permissionModeForClaudeRuntimePolicy(`). The adapter sets no SDK `sandbox` option that I saw.
- Inferred: a user could pass sandbox settings through "Launch arguments" with `--settings`.

Searched: `sandbox` in the Claude adapter files, `ClaudeProvider.ts`, `ClaudeDriver.ts` and the settings contract; `/sandbox`, `sandbox settings`, `SandboxSettings` everywhere in scope.

## 15. /tasks

**Verdict: Own version.**

- Where: a background-work line at the end of the timeline, with "Details" and "Stop". `apps/web/src/components/chat/BackgroundWorkDetails.tsx:266` ``aria-label={gt`Background work`}``, `:280` `Subagents`, `:316` `Commands` / `Tasks`
- **One Stop stops everything**, not one command. `apps/web/src/components/chat/ThreadActivityBanners.tsx:242` "One Stop interrupts the whole run, so it goes on one line only." `:380` `Stop`
  - `apps/web/src/components/chat/useThreadLifecycle.tsx:477` `await interruptThreadTurn({`
  - If the turn is already over, T3 closes the Claude process. `apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:17550` `if (currentTurn === null && turnInput.requestRuntimeRestart === true) {` then `:17559` `yield* closeLiveQueryForNativeThread(nativeThreadId);` Inferred: the background commands die with the process.
- A single subagent can be stopped: `apps/web/src/components/chat/ThreadRelationshipsControl.tsx:1185` `Stop subagent`, built on the SDK's `stopTask` (`ClaudeAdapter.ts:18980` `existing.query.stopTask(input.nativeTaskId)`).
- Dev servers have their own Stop: `docs/user/thread-sidebar.md:124` "**Running dev servers** … **Stop** to end it (macOS/Linux only)."
- When the user steers, T3 moves running commands to the background itself (`docs/user/providers-claude.md:42`).
- Harnesses: the line and panels are shared by all (inferred).

## 16. /workflows

**Verdict: Own version for watching and stopping a run inside its conversation. I found no page that lists all Claude workflow runs.**

- T3 recognises Claude's workflow tasks: `apps/server/src/orchestration-v2/Adapters/claudeWorkflowProgress.ts:10` `CLAUDE_WORKFLOW_TASK_TYPE = "local_workflow";`
- Where: among the thread's subagents, grouped by phase with counts. `apps/web/src/components/chat/ThreadSubagentsPanel.tsx:635` `const phases = workflowGroup?.phases.filter(…)` and `:820` `{phase.settledCount}/{phase.members.length}`
- Stop: `apps/web/src/components/chat/ThreadLineageWorkflowRow.tsx:189` `Stop entire workflow`, built on the SDK's `stopTask` (`ClaudeAdapter.ts:18857` `liveQuery.query.stopTask(taskId)`).
- The agents' own activity comes from transcript files. `apps/server/src/orchestration-v2/workflowAgentTranscript.ts:2` "Workflow members appear only in transcripts, not provider events."
- Finished runs stay in that thread's history (inferred).
- **Do not confuse** with T3's "Workflows" page ("Open workflows" in the command palette, `CommandPalette.tsx:2123`). That is T3's own feature: `docs/user/workflows.md:3` "Workflows (Labs) are durable TypeScript scripts that chain agents, …" I found no line connecting it to Claude Code's workflows.
- Harnesses: the Claude run view is Claude only (inferred; I found no other adapter filling `workflow`).

## 17. agent teams

**Verdict: Not found. No teammate screen or setting.**

Two traces:

- `apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:4719` `"in_process_teammate",` in a list of task types that delay T3's goal check.
  - Inferred: a teammate task would show up as an ordinary subagent, because only shell and MCP tasks are treated otherwise (`ClaudeAdapter.ts:4769`, `:14251`).
- `ClaudeAdapter.ts:4417` "A message from another session that Claude Code parked or let expire; the SDK types omit it." T3 shows a notice for that (`:4420` `peer_message_hold`). This is about messages between sessions, not a team view.

Searched: `teammate`, `agent.?teams?`, `AGENT_TEAMS`, `TeamCreate`, `TeamDelete`, `team_name`, `teamName`, `SendMessage`, `TeammateIdle`.

## 18. waiting out a usage limit

**Verdict: Own version: reset time shown, optional automatic continue after the reset, optional snooze.**

- During a turn, T3 puts a notice in the conversation. `apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:6122` "Claude usage limit reached. This turn is paused until the …" `:6124` "limit resets in …"
  - It comes from the SDK's `rate_limit_event` (`ClaudeAdapter.ts:13254` `const blocked = rateLimitInfo.status === "rejected" && !overageAllowed;`).
  - `docs/user/providers-claude.md:43` "Claude holds the turn until reset, or you can stop and resume later."
- When the turn has failed on the limit, a banner "Usage limit reached" (`apps/web/src/components/chat/UsageLimitRecoveryBanner.tsx:125`) offers `:214` `Resume at reset` (then `:211` `Cancel auto-resume`), `:213` `Resume now`, and `:225` `Snooze until reset`.
- Always-on option in Settings → Threads: `apps/web/src/components/settings/SettingsPanels.tsx:2272` "Automatically resume threads when their usage limits reset." `:2288` the snooze one. Off by default: `packages/contracts/src/settings.ts:1649` `autoResumeLimitedThreads: … succeed(false)`
- **What is sent is not the old message.** `apps/server/src/orchestration-v2/usageLimitRecovery.ts:71` `text: "Continue where you left off.",`
- It is timed by the T3 server, using T3's own data (`apps/server/src/orchestration-v2/UsageLimitRecoveryWorker.ts`).
- `docs/user/thread-sidebar.md:122` "If the provider refuses a scheduled resume without giving a new reset time, T3 Code retries after 2, 5, and 15 minutes."
- Harnesses: banner and auto-resume apply to any harness that reports a reset time (same doc line). The "paused" notice is Claude's adapter.

## 19. custom status line

**Verdict: Not found.** T3 does not run or show the `statusLine` command.

- Searched: `statusLine`, `statusline`, `status_line`, `status line`. The hits are T3's own unrelated "status line" interface parts.
- T3 has its own optional rows instead, such as context window and usage limits (`docs/user/composer.md:179`; `docs/user/usage.md:51`).

## 20. terminal session picker

**Verdict: Passed to Claude Code. T3 does nothing to put a conversation into the terminal's list; whether it appears is up to Claude Code. Not determined here.**

- The `entrypoint`: T3 sets `t3-code`. `apps/server/src/provider/Drivers/ClaudeHome.ts:81` `CLAUDE_CODE_ENTRYPOINT: "t3-code",`
- A value in the user's Claude settings `env` wins. `ClaudeHome.ts:72` "…T3 Code applies that override itself." and `:95` `const settingsEntrypoint = …`
- Inferred: Claude Code writes that value into the conversation file.
- Conversations use a given session id and are saved normally (inferred from `ClaudeAdapter.ts:2976` `: { sessionId: input.nativeThreadId };` with no `persistSession: false` there).
- T3 names the session after the thread: `apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:16554` `title: turnInput.appThread.title,`
- Not saved on purpose: the health check (`apps/server/src/provider/ClaudeProvider.ts:306` `persistSession: false,`) and T3's text generation, where supported (`apps/server/src/textGeneration/ClaudeTextGeneration.ts:84` `"--no-session-persistence"`).
- Extra sessions T3 creates that could show in the list (inferred): forks, side chats, and `ClaudeAdapter.ts:18242` copies titled "T3 Code (background compaction)".

Searched for anything about the list itself: `claude --resume`, `claude --continue`, `sdk-ts`, `sdk-cli`, `session picker`, `resume picker`. Nothing about Claude's list.

## 21. mods

**Verdict: Not found.**

Searched: `\bmods\b` in all folders (the only hits are keyboard modifiers in `packages/terminal-ghostty`); `claude code mods?`, `registerView`, `pluginUi`, `plugin_ui`, `mod_ui`, `ui_mod` in `apps/server/src`, `apps/web/src`, `packages/contracts`, `packages/shared` and `docs`; `ui_request`, `ui_view`, `ui_panel` in the Claude adapter.

- The one dialog kind T3 accepts from Claude Code is not a mod: `apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:16599` `supportedDialogKinds: ["resume_return"],`
- "MCP Apps" (interface drawn by MCP servers) is a different thing.

## 22. a command typed and sent anyway

**Verdict: Passed to Claude Code, except for the few commands T3 answers itself.**

- Passed text: the earlier report ran `/rewind` and `/status`; Claude Code answered that each "isn't available in this environment".
- A made-up `/name`: not run; inferred that it goes the same way.
- T3 keeps a message starting with `/` clean, so the command still works. `apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:3959` "A slash command runs only when it opens a plain-text prompt; its note waits for the next turn." See also `apps/server/src/orchestration-v2/ContextHandoffDelivery.ts:24` `isSlashCommandMessage`.

T3 handles these itself when sent:

- `/usage-limits` and `/fork`: `apps/web/src/components/chat/useComposerSend.ts:500` `isForkComposerCommand(promptAtSend);` and `:503` `isUsageLimitsCommand(promptAtSend)`
- `/side` and `/btw`: `useComposerSend.ts:542` `? parseSideChatCommand(promptAtSend)`
- `/clear`: `useComposerSend.ts:1038` `isClearComposerCommand(trimmed)`

One follow-up on Claude's answer:

- If Claude Code runs `/rename`, T3 renames its own thread to match. `ClaudeAdapter.ts:14411` `message.local_command === "rename" &&`

The command and skill menu itself is covered in the earlier report.
