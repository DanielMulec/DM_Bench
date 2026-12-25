# How Orca handles Claude Code's terminal-only features (structured chat)

**All of this is read, none of it is run.** Clone `references/orca`, version 1.4.214, commit `bcf5e20a`. Paths are relative to the clone. Status: finished.

**Verdicts**
- **Own version**: Orca built it for the structured chat (sometimes only part; the section says which).
- **Passed to Claude Code**: Orca does nothing itself.
- **Not found**: Orca has no version of its own that I could find. Where Claude Code still gets a setting or a typed command, the section says so.

"Inferred" marks my own conclusion. Quoted lines may be shortened with "…".

**Two facts that many sections lean on**
- Orca's chat loads the user's, project's and local Claude settings. `src/main/claude/structured/launch/claude-discovery-options.ts:6`: `export const CLAUDE_DEFAULT_SETTING_SOURCES = ['user', 'project', 'local'] as const`; used at `src/main/claude/structured/launch/claude-structured-launch-resolution.ts:71`: `settingSources: [...CLAUDE_DEFAULT_SETTING_SOURCES],`
- A typed command Orca does not own is sent as an ordinary message (details in 22).

"What was searched" for claims of absence: unless a section names other folders, `src/main/claude`, `src/main/native-chat`, `src/shared/agent-session`, `src/shared/native-chat`, `src/renderer/src/components/native-chat`.

## 1. `/status`

**Verdict: Own version, in scattered pieces. No status view, and the Claude Code version is not shown in the chat.**

- Model and permission mode: the composer's pickers (`docs/site/content/docs/agents/native-chat.mdx:121`: "Use the **model** and options pills…"; see 2 for the mode).
- Conversation id: pane menu entry **Copy Session ID**. `src/renderer/src/components/native-chat/pane/actions/NativeChatProviderSessionIdMenuItem.tsx:30`: `…copySessionId', 'Copy Session ID')`. The id comes from Orca's own agent status: `src/renderer/src/components/native-chat/pane/actions/NativeChatStructuredPaneMenuItems.tsx:31`: `const providerSessionId = useAgentStatus(paneKey)?.providerSession?.id`
- Folder: a footer chip in the composer with the path as tooltip. `src/renderer/src/components/native-chat/composer/controls/NativeChatComposerWorkspace.tsx:172`: `{path}` (that this is the working folder is inferred).
- MCP servers: `/mcp` opens Orca's own panel **MCP servers**. `src/renderer/src/components/native-chat/mcp/NativeChatMcpTray.tsx:180`: `t('components.native-chat.mcp.title', 'MCP servers')`; `src/shared/agent-session/view/structured-agent-session-composer.ts:240`: `if (command?.name === 'mcp' && controller.openMcpPanel) {`. Docs `docs/site/content/docs/agents/native-chat.mdx:119`: "Claude and Codex report live status after the chat starts."
- Account: `/usage` is Orca's own. `src/renderer/src/components/native-chat/composer/pickers/use-native-chat-resume-command.ts:43`: `'Show account and usage for this chat'`; `docs/site/content/docs/agents/usage-tracking.mdx:10`: "In a Claude or Antigravity structured chat, type `/usage` to see the account and its remaining quota".
- Version: Orca reads `claude_code_version` but only to decide its own behaviour: `src/main/claude/context-usage/claude-context-facts.ts:101`: `this.cliVersion = claudeText(message.claude_code_version)`. An installed-to-latest tooltip exists on the CLI update button (`src/renderer/src/components/agent-cli-update/AgentCliUpdateButton.tsx:189`: `installed: update.installedVersion,`), used in Settings.
- Typed `/status` goes to Claude Code, which answered "/status isn't available in this environment." (observed by the earlier probe on app 1.4.299: `references/snapshots/2026-12-24/missing-feature-display-orca/report.md`, Question B).

## 2. `/permissions`

**Verdict: Not found for seeing or editing the rules. Orca's own version covers the mode and the answer to each request.**

What exists:
- Mode picker with **Ask for approval / Accept edits / Approve for me / Full access**. `src/renderer/src/components/native-chat/session/options/controls/native-chat-permission-mode-labels.ts:33`, `:35`, `:37`, `:39`. Claude offers all four: `src/shared/agent-launch/permissions/agent-chat-permission-support.ts:12`: `modes: ['ask', 'accept-edits', 'auto', 'full-access']`.
- Built on the SDK: `src/main/claude/structured/launch/claude-structured-permission-options.ts:18`: `'accept-edits': 'acceptEdits',` and `:24`: `return mode === 'full-access' ? 'bypassPermissions' : …`; live change `src/main/claude/sdk-transport/claude-agent-sdk-control-requests.ts:295`: `query.setPermissionMode(mode)`. The picker exists for most harnesses, with fewer modes on some (Pi has none, `src/shared/agent-launch/permissions/agent-chat-permission-support.ts:84`: `pi: null,`).
- Approval cards with **Allow** and **Allow for this session**: `src/main/claude/structured/journal/claude-structured-prompt-items.ts:20-21`.
- "For this session" never writes a rule to a settings file: `src/main/claude/structured/journal/claude-structured-prompt-replies.ts:133`: `/** Claude suggests rules saved to settings files; "Allow for this session" must not persist them. */`, `:135`: `return { ...suggestion, destination: 'session' }`.
- The user's existing rules still apply, because the settings are loaded (top of report). The mode description says so: `src/renderer/src/components/native-chat/session/options/controls/native-chat-permission-mode-labels.ts:59`: `"Asks before edits and commands your settings don't allow"`.

Searched for the rest: `permissions.allow`, `permissions.deny`, "permission rules", "allow rules", "deny rules" in `src/main`, `src/shared`, `src/renderer/src`. The only rule-reading hit is Antigravity's (`src/main/text-generation/policies/source-control-antigravity-policy.ts:130`).

## 3. `/hooks`

**Verdict: Not found. Hooks run (inferred), and Orca shows what a hook blocked or said, but lists none.**

- Configured hooks come with the loaded settings (inferred). `docs/site/content/docs/agents/hooks-memory.mdx:12`: "Hooks you already have will run when Orca launches the agent in a worktree of that repo."
- Outcomes show as chat rows **Blocked by hook / Hook stopped / Stop hook feedback**: `src/shared/agent-session/journal/agent-session-hook-outcome.ts:13`, `:14`, `:16`. The file's comment (`:1`) says this is "consistently across agents".
- Ordinary hook progress is hidden: `src/main/native-chat/agent-session-wire/providers/provider-frame-disposition.ts:131-133`: `'message:system:hook_started': 'suppressed-benign',` (also progress, response).
- **Settings → Agents → Agent status hooks** (`hooks-memory.mdx:24`) is about Orca's own reporting hooks, not a view of the user's.
- Typed `/hooks` is passed through (inferred from 22).

Searched: `'/hooks'`, `settings.hooks`, "configured hooks", "Claude hooks", `PreToolUse` in `src/renderer/src`; no viewer.

## 4. `/memory`

**Verdict: Not found. Instruction files are ordinary files in Orca's editor.**

- `docs/site/content/docs/agents/hooks-memory.mdx:20`: "Claude's `CLAUDE.md` and Codex's `AGENTS.md` … are left alone … Orca surfaces them in the file explorer like any other file so you can edit them inline."
- The context ring shows how much room **Memory files** take, not their text: `src/renderer/src/components/native-chat/usage/NativeChatContextUsageRing.tsx:100`: `…categories.memoryFiles', 'Memory files')`; data from `src/main/claude/sdk-transport/claude-agent-sdk-control-requests.ts:316`: `query.getContextUsage({ detail: 'summary' })`.
- What Claude saved to memory: no view. Claude's `memory_recall` message is only classed for the timeline: `src/main/native-chat/agent-session-wire/providers/provider-frame-disposition.ts:149`: `'message:system:memory_recall': 'timeline-substantive',` (so it would appear as a generic row; inferred).
- For Orca-managed Claude accounts Orca writes an import line so the user's global file still applies: `src/main/claude-accounts/profiles/setup/claude-profile-provisioning.ts:44`: `const CLAUDE_PROFILE_MEMORY_IMPORT = '@~/.claude/CLAUDE.md\n'`.
- Do not confuse with Orca's **bot** memory (`MEMORY.md` of an Orca bot, `src/renderer/src/components/settings/bots/BotSoulAndMemoryBodies.tsx:101`); that is Orca's own feature, not Claude Code's memory.

Searched: `CLAUDE.md`, `MEMORY.md`, `memory_recall`, `autoMemory`, `auto_memory`, `memory_paths`, `memoryFiles` in `src/main`, `src/shared`, `src/renderer/src`.

## 5. `/resume`

**Verdict: Own version.**

- Where: `/resume [search]` in the chat opens **Agent Session History** (also a right sidebar tab). `src/renderer/src/components/native-chat/composer/pickers/use-native-chat-resume-command.ts:37`: `'Open Agent Session History'`; `:77-78`: "`/resume [search]` opens its Session History and `/fork` forks it; neither reaches the agent."
- Row action **Resume in New Chat**: `src/renderer/src/components/right-sidebar/ai-vault/session-list/AiVaultSessionSurfaceSwitchMenuItems.tsx:41`.
- Built on the files on disk: `docs/site/content/docs/agents/session-history.mdx:52` describes the action; the list scans `src/main/ai-vault/discovery/session-scanner-roots.ts:12`: `claude: [['.claude', 'projects']],`. Orca's chat imports the transcript: `src/main/claude/claude-cli-conversations.ts:15`: `conversationStore: ({ accountHomePath }) => join(accountHomePath, 'projects'),`. Terminal-started conversations are included.
- Claude is then resumed by the same conversation id (SDK `resume`): `src/main/claude/structured/launch/claude-structured-launch-resolution.ts:293`: `? { resume: providerSessionId }`.
- **Docs and code disagree.** `docs/site/content/docs/agents/native-chat.mdx:73` says "Both actions open a new tab with a copy of the conversation". The code for New Chat passes the original id (`src/renderer/src/components/right-sidebar/ai-vault/session-actions/ai-vault-session-resume-in-chat-launch.ts:118`: `resumeFrom: { providerSessionId: preparedSession.sessionId }`) and I saw no fork. So I infer it continues the same conversation. Worth a run before relying on it.
- Guard: `native-chat.mdx:131`: "If the same conversation is open in a terminal that might still be writing to it, Chat UI does not send a competing message."
- Harnesses: many, not Claude only (`session-history.mdx:54` names Droid, Kimi, Hermes too).

## 6. `/rewind`

**Verdict: Own version. Conversation always; files only as an opt-in, through Orca's own git snapshots.**

- Where: **Rewind to here** on a sent message (`src/renderer/src/components/native-chat/pane/actions/NativeChatContextMenuItems.tsx:153`; `docs/site/content/docs/agents/native-chat.mdx:107`). Dialog checkbox **Also rewind workspace files** (`src/renderer/src/components/native-chat/messages/actions/NativeChatRewindDialog.tsx:186`), button **Rewind chat & files** (`:215`).
- Every harness in the chat that declares rewind; Claude does: `src/main/claude/structured/claude-structured-agent-definition.ts:16`: `rewind: true,`.

Conversation:
- Orca cuts at the message before the chosen prompt (`src/main/claude/transcripts/claude-rewind-fork.ts:50`: "Rewind cuts at the prompt's parent…") and makes a new session from the transcript with the SDK's `forkSession`: `src/main/claude/transcripts/claude-conversation-fork-worker-entry.ts:57-58`: `forkSession(input.sourceSessionId, {` / `upToMessageId: throughEntryId,`.
- Until Claude writes that session, launches use: `src/main/claude/structured/launch/claude-structured-launch-resolution.ts:327`: `{ resume: fork.sourceSessionId, resumeSessionAt: fork.throughEntryId, forkSession: true }`.

Files:
- **Not Claude Code's checkpoints**: `enableFileCheckpointing` and `rewindFiles` appear nowhere in `src/` (0 hits).
- Before each turn Orca saves a git ref: `src/main/native-chat/checkpoints/rewind-checkpoint-capture-transaction.ts:139`: "Capture one pre-turn git checkpoint ref…"; `src/main/native-chat/checkpoints/git-checkpoint-env.ts:9`: `'refs/orca/checkpoints'`; built with `git add -A` on a temporary index (`src/main/native-chat/checkpoints/git-checkpoint-lfs-stage.ts:124`), `write-tree`, `commit-tree` (`src/main/native-chat/checkpoints/git-checkpoint-capture.ts:218`, `:242`). So gitignored files are not saved (inferred from `git add`).
- Restored after the conversation step: `src/main/native-chat/agent-session-wire/rewind/structured-rewind-files.ts:52`: `restored = await context.rewindCheckpoints.restoreForRewind(`.
- Scope, from the UI text `src/renderer/src/i18n/locales/en.json:24302`: "Undoes both agent and manual file edits made since this turn."
- Git only: `src/renderer/src/i18n/locales/en.json:24308`: "This folder is not a Git repository."
- Files-only rewind (keeping the conversation): not offered in the dialog (inferred: the only choices are "Rewind" and "Rewind chat & files").
- Typed `/rewind` is passed to Claude Code, which says it is not available (earlier report).

## 7. `/login`

**Verdict: Own version (a sign-in button and Orca account management).**

- When a chat fails as signed out: a **Sign in** button (`src/renderer/src/components/native-chat/host-access/native-chat-sign-in-notice.ts:97`: `t('accounts.claude.signIn', 'Sign in')`), with the row "Not sent: {{agent}} isn't signed in." (`src/renderer/src/components/native-chat/host-access/NativeChatSignInRow.tsx:130`); afterwards "Signed in. Send again." (`:53`).
- It opens a terminal running the CLI: `src/shared/agent-session/lifecycle/launch/agent-session-setup-commands.ts:17`: `loginCommand: ['claude', 'auth', 'login'],`; `src/renderer/src/components/native-chat/host-access/native-chat-terminal-sign-in.ts:71`: "Sign-in by running `command` in a terminal on the chat's host, signed into the chat's account."
- For an Orca-managed account, Orca signs that account in itself: `src/renderer/src/components/native-chat/host-access/native-chat-host-setup.ts:192`: "A managed account owns sign-in…"; `src/main/claude-accounts/sign-in/claude-login-session.ts:72`: `runCommand(['auth', 'login', '--claudeai'], folder, …`.
- Switching accounts: **Settings → Accounts** (**Sign in with Claude**, `src/renderer/src/components/settings/accounts/add-account.tsx:108`) and `docs/site/content/docs/agents/claude-code.mdx:24`: "Orca supports multiple Claude accounts and can swap between them in one click".
- Exists for several harnesses; managed accounts differ per provider.
- Typed `/login` is passed through (inferred from 22).

## 8. `/add-dir`

**Verdict: Not found for a running conversation. A folder can be set in advance, and that setting is passed to Claude Code.**

- `--add-dir` written in **Settings → Agents → Arguments** (`docs/site/content/docs/settings.mdx:114`: "Structured native chats use the same saved command and arguments.") is turned into the SDK's `additionalDirectories`: `src/main/claude/structured/launch/claude-structured-launch-args.ts:74`: `if (flag === 'add-dir') {`, `:78`: `additionalDirectories.push(...values)`.
- It applies when a Claude process starts, to all chats of that setting (inferred).
- Orca adds folders of its own at launch (attachments, visuals): `src/main/claude/structured/launch/claude-discovery-options.ts:30`: `...(input.attachmentDirectory ? [input.attachmentDirectory] : []),`.
- Typed `/add-dir` is passed through (inferred).

Searched: `add-dir`, `addDir`, `addDirectories`, `additionalDirectories`, `register_repo_root`, `registerRepoRoot`. No chat control.

## 9. `/branch`

**Verdict: Own version, named Fork.**

- Where: **Fork from this response** on the last reply of a finished turn (`docs/site/content/docs/agents/native-chat.mdx:57`), or `/fork` (`src/renderer/src/components/native-chat/composer/pickers/use-native-chat-resume-command.ts:51`: `'Fork this chat from its latest response'`; `:135`: "Send /fork on its own, then write in the new chat.").
- Result: a new chat next to the original, same workspace, agent, model and permission mode (`native-chat.mdx:57`). The files are not copied (inferred from "same workspace").
- Claude: `src/main/claude/structured/claude-structured-agent-definition.ts:17`: `fork: 'checkpoint',`; the transcript is copied with the SDK's `forkSession` (`src/main/claude/transcripts/claude-conversation-copy.ts:63` → `claude-conversation-fork-worker-entry.ts:57`).
- Harnesses: all that can fork; others get the history carried into a new chat (`native-chat.mdx:57`).
- `/branch` itself is not an Orca command for Claude; typed, it is passed through (inferred).

## 10. `/btw`

**Verdict: Own version.**

- Where: `/btw <question>` or `/side <question>`; the draft gets a **Side chat** pill (`src/renderer/src/components/native-chat/composer/editor/NativeChatSideChatPill.tsx:13`). Menu text `src/renderer/src/components/native-chat/composer/pickers/use-native-chat-side-chat-command.ts:31`: `'Ask a side question in a fork beside this chat'`.
- Built as a fork (9), not as Claude Code's own side question: `src/renderer/src/components/native-chat/composer/pickers/use-native-chat-side-chat-command.ts:56`: "…asks it in a fork beside the chat and never reaches the agent."; `src/renderer/src/components/native-chat/messages/actions/native-chat-fork-launch.ts:63`: "its question, if any, is the fork's first message."
- So the answer lands in a second chat that stays open and has tools like any chat (tools: inferred).
- Limits: needs a finished reply (`src/renderer/src/components/native-chat/messages/actions/use-native-chat-side-chat.ts:143`: "Available after the first reply."); text only (`src/renderer/src/components/native-chat/composer/pickers/use-native-chat-side-chat-command.ts:113`).
- Every harness that can fork; where Orca can't, `/btw` stays the agent's (`use-native-chat-side-chat.ts:28`).

## 11. `/diff`

**Verdict: Own version (per-turn changed files), plus Orca's Source Control panel for the whole folder.**

- Per turn: **{{count}} changed files** with line counts and inline diffs. `src/renderer/src/components/native-chat/tools/diffs/NativeChatTurnDiffRollup.tsx:142`; `docs/site/content/docs/agents/native-chat.mdx:114`: "Successful Claude and Codex edits can appear as a changed-file summary with line counts".
- Built from the edit tool calls in the conversation: `src/shared/native-chat/tools/native-chat-turn-diffs.ts:51`: `return normalizedToolEditFiles(edit.call, edit.result)?.[edit.fileIndex]`. So files changed by a shell command are probably missing (inferred).
- Whole conversation in one view: not found. The git view of the folder is Orca's **Source Control** (`src/renderer/src/i18n/locales/en.json:17991`), not tied to the conversation (inferred).
- Claude and Codex per the docs. Typed `/diff` is passed to Claude Code (inferred).

## 12. `/export`

**Verdict: Not found.**

Nearby, not an export of the conversation:
- **Copy message** (`src/renderer/src/i18n/locales/en.json:24096`), **Copy code** per block (`docs/site/content/docs/agents/native-chat.mdx:133`).
- Session History: **Copy session ID / Copy log path** and **Open log / Reveal log** for the raw transcript file (`docs/site/content/docs/agents/session-history.mdx:57-58`).
- The only "Export session to HTML" text belongs to the OMP harness (`src/renderer/src/components/native-chat/composer/pickers/native-chat-description-catalog.ts:13`: `['export', 'ompExport', …]`).

Searched: "export chat/conversation/transcript/session", "Export as", "copy conversation/transcript/chat", "save chat", "share chat/session", `transcriptToMarkdown`, `messagesToMarkdown` in `src/renderer/src` (with `en.json`), `src/shared`, `src/main`; `transcript|export` in `src/cli/specs`. Typed `/export` is passed through (inferred).

## 13. `/plugin`

**Verdict: Not found (no install, switch, or marketplace). Installed plugins are passed to Claude Code through its settings.**

- Orca only reads which plugins are on, to list their skills in the `/` menu: `src/main/skills/discovery/claude-plugin-skill-sources.ts:43`: `'plugins', 'installed_plugins.json'`, `:61`: `const configured = settings?.enabledPlugins`. Label **Claude plugins** (`src/renderer/src/i18n/locales/en.json:36276`).
- Orca's bot feature also reads the list (`src/main/bots/bot-tools-claude.ts:111`).
- Orca loads its own plugin for visuals into the chat: `src/main/claude/structured/launch/claude-discovery-options.ts:37`: `plugins: [{ type: 'local' as const, path: input.visuals.pluginDir }]`.
- **Do not confuse** with Orca's own plugin system (`src/main/ipc/register-core-handlers/register-core-handlers.ts:241`: `pluginSystemEnabled`), which is for Orca extensions.
- Typed `/plugin` is passed through (inferred).

Searched: "claude plugin", `'plugin', `, `/plugin`, `enabledPlugins`, `installed_plugins`, `marketplace`, `reloadPlugins`, `reload_plugins` in `src/main`, `src/shared`, `src/renderer/src`. No Claude plugin manager.

## 14. `/sandbox`

**Verdict: Not found. Sandbox settings in the user's files are loaded by Claude Code (inferred).**

- One related piece: the approval card puts a command's "skip the sandbox" flag first: `src/shared/agent-session/requests/prompts/agent-session-approval-shell-detail.ts:7`: "the sandbox opt-out first", `:24`: `const { command, dangerouslyDisableSandbox, …`.
- Orca passes no `sandbox` option to the SDK. The other "sandbox" hits in `src/main/claude` are the text of an internal read-only run (`src/main/claude/claude-structured-read-only-options.ts:11`).

Searched: `sandbox` in `src/main/claude`, `src/shared/agent-session`, `src/renderer/src/components/native-chat`, `src/renderer/src/components/settings/agents`. Typed `/sandbox` is passed through (inferred).

## 15. `/tasks`

**Verdict: Own version.**

- Where: the background-task strip in the chat. `docs/site/content/docs/agents/native-chat.mdx:139`: "Its summary counts agents, shells, monitors, workflows, and other tasks; expand it for grouped rows with names, state dots, and elapsed time."
- Stop one or all: `src/shared/agent-status/presentation/background-tasks/background-task-copy.ts:12`: `stopTask: 'Stop {{value0}}',`, `:13`: `stopAll: 'Stop background tasks',`.
- Built on the SDK: `src/main/claude/sdk-transport/claude-agent-sdk-control-requests.ts:305`: `query.stopTask(taskId)`, called from `src/main/claude/structured/turns/claude-structured-control-actions.ts:142`. Rows come from Claude's task messages (`src/main/claude/background-tasks/claude-background-task-tracker.ts`).
- Orca also moves running work to the background on its own when you steer mid-turn: `src/main/claude/structured/launch/claude-structured-message-options.ts:222`: "…top-level subagents and commands move to the background".
- Note: the chat's main **Stop** ends the Claude process "including background commands and subagents" (`native-chat.mdx:106`).
- Claude and Codex (Grok too, `native-chat.mdx:139`).

## 16. `/workflows`

**Verdict: Own version, only partly: a workflow is one row among background tasks. No browser of runs.**

- Claude's `local_workflow` task becomes kind `workflow`: `src/shared/agent-hook-listener/providers/claude/background-tasks/claude-background-task-kind.ts:11-12`.
- Label **Workflow**: `src/renderer/src/components/native-chat/tools/tasks/dock/worker-dock-labels.ts:37`; its agents are listed separately (`:52`: "workflows (whose agents are listed on their own)"). Count text `background-task-copy.ts:25`: `'{{count}} workflow'`.
- Finished tasks are kept as settled rows: `src/shared/agent-session/background-tasks/agent-session-background-task-wire.ts:40`: `settledTasks?: AgentSessionBackgroundTask[]`. How long they survive (restart, old runs): not checked.
- Not found: phases, a run list, reading run files. Searched `workflow`, `local_workflow`, `workflow_progress`, `workflowName`, `workflows/`, `wf_` in the default folders plus `src/main/ai-vault`.

## 17. Agent teams

**Verdict: Not found in the structured chat. Orca's answer is terminal-only.**

- Terminal: a separate agent **Claude Agent Teams**, started with `orca claude-teams` (`src/cli/specs/core.ts:43`; `docs/site/content/docs/agents/supported.mdx:30`: "Disabled by default … with native panes for each teammate"). Orca sets `src/main/runtime/terminal/launch/claude-agent-teams-shim-env.ts:47`: `env: { CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: '1' }`.
- No chat for it: it is not in the chat agent list `src/shared/agent-launch/permissions/agent-chat-permission-support.ts:35` (`export const NATIVE_CHAT_AGENTS = [`, inferred from the list).
- If Claude in a chat does report a teammate task, Orca treats it as an ordinary agent row: `src/shared/agent-hook-listener/providers/claude/background-tasks/claude-background-task-kind.ts:9`: `case 'teammate':` (inferred).
- `docs/site/content/docs/agents/claude-code.mdx:28` mentions teammates as child rows; that page is about terminal sessions (`docs/site/content/docs/agents/claude-code.mdx:16`: "In any worktree, open a terminal and pick **Claude Code**").

Searched `AGENT_TEAMS`, `agentTeams`, "agent teams", `TeamCreate`, `teammate` in `src/main/claude/structured`, `src/main/native-chat` and the shared/renderer chat folders. "teammate" hits there mostly mean another person in Orca's shared agents.

## 18. Waiting out a usage limit

**Verdict: Own version: reset time shown, a continue message sent after the reset, can be cancelled.**

- Notice: `src/shared/agent-session/failures/agent-session-failure-copy.ts:211-217`: "{{agent}} hit its usage limit." / "…hit its {{window}} limit." (session, weekly, weekly model, extra usage) / "It resets at {{when}}."
- Source for Claude: the SDK's `rate_limit_event` (`src/main/claude/structured/journal/claude-usage-limits.ts:126`) and the CLI's limit line.
- Setting: **Resume chats when usage limits reset** (`src/renderer/src/components/settings/chat/chat-behavior-search.ts:34`), on by default (`src/shared/native-chat/settings/native-chat-usage-limit-auto-continue.ts:7`: "On by default: when a chat stops on a usage limit with a known reset time, send it…"). The docs call it "Continue chats automatically when a usage limit resets" (`native-chat.mdx:84`).
- What is sent is a **fixed text, not your message**: `src/shared/native-chat/transcript/continuation/native-chat-usage-limit-cut.ts:16`: "Continue where you left off. Retry with the same models you were using, including for subagents." Sent at `src/main/native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-continue-message.ts:32`.
- Card choices: **Continues at {{time}}**, **Resume when usage resets**, **Don't continue at {{time}}** (`src/renderer/src/components/native-chat/usage/NativeChatUsageLimitRowControls.tsx:229`, `:241`, `:319`).
- Limits: `src/shared/native-chat/transcript/continuation/native-chat-usage-limit-cut.ts:35`: `…MAX_OVERDUE_MS = 24 * 60 * 60 * 1000`; `native-chat.mdx:84`: "closed chats or sleeping workspaces wait until reopened or awakened."
- Messages you queued stay as cards after a failed turn until a successful one or **Resume** (`native-chat.mdx:104`).
- Claude and Codex per docs (`:84`). Automatic account switching on a limit is described for Codex chats (`docs/site/content/docs/agents/usage-tracking.mdx:52`).

## 19. Custom status line

**Verdict: Not found in the structured chat.**

- Orca's only `statusLine` work is for terminal sessions: it installs its own reporter for usage numbers and leaves a user's own alone: `src/main/claude/hooks/statusline-install.ts:23`: `if (slot === 'user' || (slot === 'empty' && existsSync(markerPath))) {`; `src/main/claude/hooks/statusline-script.ts:28`: "emit no stdout to preserve the terminal statusline."
- The docs point to the terminal: `docs/site/content/docs/agents/native-chat.mdx:164`: "The terminal shows everything the agent prints, including every status line."

Searched `statusLine`, `status_line`, `statusline` in the default folders; the hits are unrelated (a host notice component, MCP row text, Codex's own `/statusline` command entries).

## 20. Terminal session picker

**Verdict: Own version of the hand-over (a copy to a terminal). Nothing found about the terminal's own list.**

- Orca stamps its chats: `src/shared/agent-launch/startup/claude-chat-entrypoint.ts:4`: `const ORCA_CLAUDE_CHAT_ENTRYPOINT = 'orca'`; `:22`: `{ [CLAUDE_ENTRYPOINT_ENV]: ORCA_CLAUDE_CHAT_ENTRYPOINT },` (the env var is `CLAUDE_CODE_ENTRYPOINT`, `:3`). Applied at `src/main/claude/child-process/claude-agent-sdk-process-spawn.ts:123`. Comment `:15`: "Only structured chats own this identity". **Why `orca`, and what it does to `claude --resume`, the code does not say.**
- Where the file goes: the normal Claude folder, since Orca uses the SDK's own persistence (inferred). Managed accounts link `projects` back to the default home (`src/main/claude-accounts/profiles/setup/claude-profile-history.ts:17`: `'projects',`; `:28`: "Link the default home's `name` folder in place of the profile's").
- Orca's route: **Continue in terminal** / **Resume in New Terminal** make a copy (`docs/site/content/docs/agents/native-chat.mdx:73`, `:77`; `src/main/ai-vault/structured-sessions/structured-chat-cli-fork.ts:111`).
- And `native-chat.mdx:73`: "Once a conversation is reserved for structured chat, use the chat rather than terminal **Resume**".

Searched `entrypoint`, `claude --resume`, `--continue`, "resume picker" in `src/` and `docs/`. No statement about the CLI's picker. Needs a run.

## 21. Mods

**Verdict: Not found: the structured chat draws no mod interface. It does notice one case and stops.**

- If a plugin asks for keyboard focus on a pane during a turn, Orca stops the Claude process with: `src/shared/agent-session/failures/agent-session-failure-copy.ts:150`: '{{agent}} stopped because the "{{plugin}}" plugin is waiting for input in a terminal pane. Disable the plugin for chat sessions, or run the task in a {{agent}} terminal.'
- Detection: `src/main/claude/sdk-transport/claude-plugin-ui.ts:14`: `message.subtype !== 'ui_panes'`, `:17`: `focus_requested_id`; exit at `src/main/claude/structured/lifecycle/claude-structured-plugin-ui-recovery.ts:37`.
- Other pane messages: unlisted Claude system messages are hidden (`src/main/native-chat/agent-session-wire/providers/provider-frame-disposition.ts:251-252`: `if (isUnmodeledClaudeSystemFrame(kind)) {` → `'suppressed-benign'`; that this covers `ui_panes` is inferred).
- Dialogs: `src/main/claude/structured/launch/claude-structured-launch-resolution.ts:72`: `supportedDialogKinds: [],`.
- Unrelated but easy to mistake: Orca ships its **own** mod into Claude **terminals** (`src/main/claude/agent-view/agent-view-plugin.ts:17`: `modules: ['./register.js']`; `src/renderer/src/i18n/locales/en.json:16436`: "Orca loads a local plugin in new Claude CLI terminals and adds a shortcut.").

## 22. A command typed and sent anyway

**Verdict: Passed to Claude Code, except the names Orca owns.**

- `src/shared/agent-session/view/structured-agent-session-composer.ts:265`: `return { handled: false, accepted: false, error: null }` (not Orca's, so it is sent as a message). Docs `docs/site/content/docs/agents/native-chat.mdx:120`: "Agent-owned commands pass through to the agent instead of being rejected by the chat surface."
- Orca answers itself (for Claude): `/model`, `/effort` (`src/shared/agent-session/view/structured-agent-session-slash-menu.ts:36` onward), `/clear`, `/compact` (`:17-18`), `/plan` (`:85`), `/mcp` (`structured-agent-session-composer.ts:240`), `/resume`, `/fork`, `/usage` (`src/renderer/src/components/native-chat/composer/pickers/use-native-chat-resume-command.ts:77-78`, `:253`), `/btw`, `/side` (section 10).
- Refused by Orca: `/reset` and `/new` (and `/clear` sent as a message). `src/main/claude/structured/dispatch/claude-structured-dispatch-content.ts:209`: `/^\/(clear|reset|new)(?:\s|$)/`; text `src/shared/agent-session/failures/agent-session-failure-copy.ts:172`: "This command isn't available in {{agent}} chats, so it was not sent." A user's own command or skill of that name is sent (`:211`).
- A longer, multi-line message starting with a command name goes to the agent (`structured-agent-session-composer.ts:80`).
- What comes back: the earlier probe saw "/status isn't available in this environment." and the same for `/rewind`, with no Orca notice (report of 2026-12-24, Question B, app 1.4.299). Orca hides some local-command feedback when replaying history: `src/main/claude/transcripts/claude-local-command-reply.ts:10`: "Only reporting commands like /recap replay; effect-only feedback (/model, /color) stays hidden."
- A made-up `/name`: passed the same way (inferred). What Claude Code replies: not established (not run).
- Slash menu contents and the terminal-backed chat's "… in Terminal" commands: see the earlier report. Those live in `src/shared/native-chat/input/commands/native-chat-slash-commands.ts` (`:41`: `'View status in Terminal', opensInTerminal: true`).

### The `terminal_slash_commands` field

- In the test recordings under `src/main/claude/__fixtures__/` (Claude Code 2.1.280, in the `system/init` message) there are 8 init messages with the field.
- 4 of them hold `["doctor", "color", "reload-plugins"]` (`claude-adapter-capture-early-steer.jsonl:8`, `claude-adapter-capture-fold.jsonl:8`, `claude-adapter-capture-miss.jsonl:8` and `:63`). All three names are **also** in the same message's `slash_commands` (46 entries).
- The other 4 are empty, and their `slash_commands` is empty too (`claude-adapter-capture-slash-goal.jsonl:8`, the three `claude-lifecycle-capture-*.jsonl`).
- None of `status`, `permissions`, `rewind`, `resume`, `login` and so on appear in it. So it is **not** a list of the commands that are missing. It looks like listed commands that are meant for a terminal (inferred).
- No `.ts`/`.tsx` file in `src/` reads the field.
