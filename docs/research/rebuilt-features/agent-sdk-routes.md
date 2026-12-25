# Routes through the Agent SDK for 22 terminal-only features

**All of this is read, none of it is run.** SDK `@anthropic-ai/claude-agent-sdk` **0.3.358** (its `package.json` names Claude Code 2.1.358). Installed `claude --version`: **2.1.358**.

## How to read the citations

- `T:` = type definitions, `/Users/danielmulec/Projekte/dm-bench-scratch/session-view-capture/node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts`
- `TT:` = `sdk-tools.d.ts` in the same folder
- `JS:` = `sdk.mjs` in the same folder. This is the SDK's runtime code, **not** type definitions and not one of the listed sources. The file is minified: lines are very long, so search for the quoted text.
- `P24:` = page under `/Users/danielmulec/Projekte/DM_Bench/references/snapshots/2026-12-24/claude-code-control/`
- `P25:` = page under `/Users/danielmulec/Projekte/DM_Bench/references/snapshots/2026-12-25/claude-desktop-docs/pages/`
- "inferred" = my conclusion, no line says it.

## One finding that affects many features

The runtime has methods on the `query()` object that the public `Query` interface in `sdk.d.ts` does not declare. I call these **undeclared**. A TypeScript program needs a cast to call them, and nothing promises they stay (inferred). I did not find their names in the P24 or P25 pages. Whether `claude` 2.1.358 answers each one is not run.

- `JS:268` `async getHooksListing(){return(await this.request({subtype:"get_hooks_listing"})).response}`
- `JS:268` `async listPermissionRules(){...subtype:"list_permission_rules"...}`; also `getSettings`, `getTaskOutput`, `askSideQuestion`
- `JS:270` `async getStatus(){...subtype:"get_status"...}async exportConversation(){...subtype:"export_conversation"...}`; also `getMemoryDialog`, `getSandboxDialog`, `claudeAuthenticate`

Some of them have declared request and response types in `sdk.d.ts` (hooks, permission rules, settings, task output). `getStatus`, `exportConversation`, `getMemoryDialog`, `getSandboxDialog` and `claudeAuthenticate` have **no types at all** (searched `get_status`, `export_conversation`, `get_memory_dialog`, `get_sandbox_dialog`, `claude_authenticate` in `sdk.d.ts`: no hits), so the shape of their answers is unknown.

## 1. /status

**Verdict: Buildable from parts** (all declared). An undeclared `getStatus()` may give it in one call.

Parts:
- Version, model, mode, id, folder, MCP servers: the `system`/`init` message. [types] `T:7416` `claude_code_version: string;`, then `cwd`, `mcp_servers`, `model`, `permissionMode` in the same type (`SDKSystemMessage`, around `T:7407-7440`). `session_id` is on the message.
- Account: [types] `T:3858` doc "Get information about the authenticated account." `T:3862` `accountInfo(): Promise<AccountInfo>;` with `email`, `organization`, `subscriptionType`, `apiProvider` (`T:25-35`).
- MCP status, live: [types] `T:3744` `mcpServerStatus(): Promise<McpServerStatus[]>;`
- The program adds: the screen, and tracking changes to model and mode between turns.
- Inferred: `init` comes with a turn, so before the first message use `initializationResult()` (`T:3693`, gives `account`, `claude_code_version`).

Shortcut: [SDK code] `JS:270` `async getStatus()` (undeclared, answer shape unknown).

Firmness: the parts are public and unmarked. `getStatus` is undeclared.

## 2. /permissions

**Verdict: Buildable from parts.** Showing the rules is one call (undeclared method); editing saved rules is not.

- Show: [types] `T:5767` "Requests the session's live permission rules and workspace directories — the same data /permissions lists in the terminal". [types] `T:5780` `export declare type SDKControlListPermissionRulesResponse`. Each rule has `behavior`, `source`, `rule`, `editability` (`T:6902-6924`).
- Method: [SDK code] `JS:268` `async listPermissionRules()` (undeclared).
- Edit, only while answering a permission prompt: [types] `T:2981` `updatedPermissions?: PermissionUpdate[];`. `PermissionUpdate` has `addRules`, `replaceRules`, `removeRules`, `setMode`, `addDirectories`, `removeDirectories` (`T:2997-3024`). `T:3026` destinations: `'userSettings' | 'projectSettings' | 'localSettings' | 'session' | 'cliArg'`.
- Edit for this session only: [types] `T:3669` `applyFlagSettings(settings: {` (a second call "replaces the entire `permissions` object", doc above it).
- Not by `updateSettings()`: [types] `T:3678` "The handler accepts only an explicit key allowlist per file (localSettings: outputStyle; userSettings: effortLevel..." (`T:3677-3679`).
- So for adding or removing a saved rule at any time, the program edits the settings JSON itself (inferred). Page on what Desktop does: [page] `P24:commands.md:142` "In the desktop app, edit your settings files instead."

Not covered by these: the dialog's "recent auto mode denials" and classifier-rule tabs (`P24:commands.md:142`); a program only sees denials as they happen (`T:6860` "Emitted when a tool call is auto-denied...").

Firmness: request and response types declared; the method is undeclared.

## 3. /hooks

**Verdict: Direct route** (undeclared method, declared types).

- [types] `T:4979` "Returns the hooks listing the CLI's read-only /hooks menu renders: settings-file, session, and plugin hooks grouped by event and matcher, with display-ready strings..."
- [types] `T:4981-4983` `SDKControlGetHooksListingRequest = { subtype: 'get_hooks_listing'; }`; the answer type follows from `T:4988`.
- [SDK code] `JS:268` `async getHooksListing()`
- [page] `P24:hooks.md:788` "Type `/hooks` in a terminal session to open a read-only browser for your configured hooks."

So the feature (show hooks) is fully covered. The types also mention editing through a `claude edit-hook` command (`T:5060`), which I did not look into.

Fallback with public API: `resolveSettings()` (`T:4145`, marked `@alpha`) gives hooks from settings files only (inferred).

Firmness: request type is not exported (`declare type`), method undeclared.

## 4. /memory

**Verdict: Buildable from parts.** An undeclared `getMemoryDialog()` exists with no types.

Parts:
- Which instruction and memory files are loaded: [types] `T:3755` `getContextUsage(...)`; its answer has `memoryFiles: { path: string; type: string; tokens: number; }[]` (`T:4869-4873`).
- Instruction files as they load: [types] `T:1299-1308` `InstructionsLoadedHookInput` with `file_path`, `memory_type: 'User' | 'Project' | 'Local' | 'Managed'`, `load_reason`.
- Memories recalled into a turn: [types] `T:6618-6640` `SDKMemoryRecallMessage` (`subtype: 'memory_recall'`, `path`, `scope`).
- Where auto memory lives: [types] `T:11277` `autoMemoryDirectory?: string;` doc: "When unset, defaults to ~/.claude/projects/<sanitized-cwd>/memory/." On/off: `T:11273` `autoMemoryEnabled?: boolean;`
- [page] `P24:agent-sdk_claude-code-features.md:100` "Auto memory at `~/.claude/projects/<project>/memory/` | Loaded into the system prompt at session start." Load places for `CLAUDE.md` are listed at `:116-122` of the same page.
- The program adds: finding the files, reading and writing them as ordinary files, the editor. `readFile()` (`T:3802`) only reads, and only what the Read tool may read.

Shortcut: [SDK code] `JS:270` `async getMemoryDialog()` (undeclared, shape unknown).

Gaps: `memory.md` is not in either snapshot, so I did not read Anthropic's memory page. I did not confirm how `AGENTS.md` is loaded (only `P24:claude-directory.md:215` mentions it).

Firmness: the memory folder is documented; I saw no warning that memory files' format is internal. `memory_recall` is public.

## 5. /resume

**Verdict: Direct route** (public). Terminal conversations are included.

- List: [types] `T:1361` `export declare function listSessions(...)`. With `includeProgrammatic` (`T:1398`), doc `T:1388-1393`: "IDE session pickers pass `false` for parity with terminal `/resume`." Each row has `sessionId`, `summary`, `lastModified`, `customTitle`, `firstPrompt`, `gitBranch`, `cwd`, `tag` (`T:7279-7322`).
- History: [types] `T:1122` `getSessionMessages(...)`; doc: "Parses the transcript, builds the conversation chain via parentUuid links, and returns user/assistant messages..."
- Continue it: [types] `T:2476` `resume?: string;` doc "Session ID to resume." Also `T:1919` `continue?: boolean;`, `T:2041` `forkSession?: boolean;`
- Also: `getSessionInfo` (`T:1092`), `renameSession` (`T:4042`), `deleteSession` (`T:791`), `tagSession` (`T:11870`).
- [page] Desktop does the same: `P25:desktop.md:1529` "Desktop continues the same session rather than a copy, so `claude --resume` in the terminal still finds it afterwards."

Care:
- [page] `P24:sessions.md:264` "If you resume the same session in two terminals or two `claude -p` runs at the same time, both write to one transcript... messages from one of them can be missing."
- [page] `P25:desktop.md:1525` tells the user to "Close the session in the terminal" first.

Firmness: the functions are public and unmarked. They read the transcript files, whose format Anthropic calls internal: [page] `P24:sessions.md:299` "The entry format is internal to Claude Code and changes between versions, so scripts that parse these files directly can break on any release." Using the SDK functions, the program does not parse the files itself; keeping them in step with the format is the SDK's job (inferred).

## 6. /rewind

**Verdict: Buildable from parts.** Two public routes, one for files and one for the conversation. No single "both" call.

**Files**
- [types] `T:3864` doc "Rewind tracked files to their state at a specific user message." `T:3871` `rewindFiles(userMessageId: string, options?: {` with `dryRun`.
- Needs [types] `T:2025` `enableFileCheckpointing?: boolean;`. [page] `P24:agent-sdk_file-checkpointing.md:665` the error appears when "running an SDK session, including a resumed one, whose options don't enable checkpointing."
- Message ids: [page] `P24:agent-sdk_file-checkpointing.md:98` `extraArgs: { "replay-user-messages": null } // Required to receive checkpoint UUIDs in the response stream`. `:158`: tool-result user messages have a UUID "but it isn't a checkpoint."
- [page] `:29` "File rewinding restores files on disk to a previous state. It does not rewind the conversation itself."

**Conversation**
- [types] `T:2484-2490` "When resuming, only resume messages up to and including the message with this UUID. Use with `resume`." `resumeSessionAt?: string;`
- [types] `T:2541` `resumeDropsTurn?: string;`: a guard that refuses the resume if more than the named turn would be dropped. Its doc: print/headless lane only.
- With `forkSession: true` the original stays whole (inferred from `T:2038-2041`).
- Needs a new `query()`; I found no in-place conversation rewind (searched `rewind_conversation` in `sdk.d.ts` and `sdk.mjs`: none).

**Both to the same message**
- Possible (inferred, no line says it): call `rewindFiles(promptId)` with the id of the prompt, then resume with `resumeSessionAt` = the id of the last entry **before** that prompt. The two ids are different: files take the user message, the conversation takes the last entry kept.
- **Trap:** [types] `T:1043-1044` on `forkSession()`: "Forked sessions start without undo history (file-history snapshots are not copied)." So rewind files **before** forking with that function. Whether the `forkSession: true` option keeps the history: not found.

**Not covered** ([page] `P24:checkpointing.md`)
- `P24:checkpointing.md:93` "A file that only Bash commands changed isn't tracked and stays as it is."
- `:102` "Any other subagent: rewinding restores only the files Claude had already edited in your conversation."
- `:106` restoring "can discard changes you or another session made to that file after the selected checkpoint."
- `:110` a message typed while Claude was working "has no checkpoint of its own."
- `:116` symlinked or hard-linked paths are skipped. The result counts them: `T:4208-4225` `skippedLinks?: number;` (not filled on a dry run).
- `:30` snapshots are deleted "by default about 30 days after the session last saved one."
- [page] `P24:agent-sdk_file-checkpointing.md:629` "Creating, moving, or deleting directories is not undone by rewinding"
- The menu's "Summarize from here / up to here" (`P24:checkpointing.md:45-46`): no SDK route found (searched `rewind`, `summar` among `Query` methods).
- Whether an SDK program can rewind files of a conversation that was run in the terminal: not found.

Firmness: both routes public and unmarked.

## 7. /login

**Verdict: Buildable from parts.** An undeclared sign-in flow exists.

Parts:
- Who is signed in: [types] `T:3862` `accountInfo()`.
- Sign in or switch: run the CLI. [page] `P24:cli-reference.md:33` "`claude auth login` | Sign in to your Anthropic account... `--console` to sign in with Anthropic Console". `:34` `claude auth logout`. `:35` "`claude auth status` | Show authentication status as JSON."
- The program adds: starting that command and waiting for it. Whether it completes without a terminal is not run.
- A sign-in status message exists: [types] `T:4545` `SDKAuthStatusMessage` (`isAuthenticating`, `output`, `error`).

Shortcut: [SDK code] `JS:270` `claudeAuthenticate(...)`, `claudeOAuthCallback(...)`, `claudeOAuthWaitForCompletion()` (undeclared, no types).

**Policy, read before building this**
- [page] `P24:agent-sdk_overview.md:53` "Unless previously approved, Anthropic does not allow third party developers to offer claude.ai login or rate limits for their products, including agents built on the Claude Agent SDK."
- [page] `P24:legal-and-compliance.md:63` "developers may not collect, store, or intermediate Claude.ai credentials or session tokens — sign-in to a Claude account must complete through Anthropic's own flow."
- [page] `P24:legal-and-compliance.md:65` "Nor does it prevent an end user from signing in to the unmodified Claude Code binary with their own Claude subscription..."
- [page] `P24:legal-and-compliance.md:34` products running Claude Code "may not remove, disable, or restrict any authentication method built into it".

Inferred: launching Anthropic's own `claude auth login` is on the safer side; driving the OAuth steps through `claudeAuthenticate` needs a legal reading. I am not judging that.

## 8. /add-dir

**Verdict: Direct route** (public).

- [types] `T:3669` `applyFlagSettings(...)` with `{ permissions: { additionalDirectories: [...] } }`.
- [page] `P24:agent-sdk_typescript.md:808` "**Applied on the next turn**: `ultracode`, `permissions` rules, `permissions.additionalDirectories`, `hooks`..."
- Care: [types] in the doc above `T:3669`: "Successive calls shallow-merge top-level keys — a second call with `{permissions: {...}}` replaces the entire `permissions` object". So resend all folders and rules set earlier.
- At start: [types] `T:1856` `additionalDirectories?: string[];`
- While answering a permission prompt: `addDirectories` in `PermissionUpdate` (`T:3017`).

Not the same as `/add-dir`:
- [page] `P24:permissions.md:794` folders from the settings key don't load skills, commands and subagents the way `--add-dir` / `/add-dir` / the SDK start option do; to load them, list the directory in `.claude/settings.local.json` (v2.1.349 or later).
- There is a `register_repo_root` request (`T:6118` doc: "optionally reload CLAUDE.md, skills, and plugins") but "The directory must resolve to a strict subdirectory of cwd, or of a directory passed at launch", and `sdk.mjs` has no method for it (searched: 0 hits).

Firmness: public.

## 9. /branch

**Verdict: Direct route** (public).

- [types] `T:1037-1050` "Fork a session into a new branch with fresh UUIDs... Supports `upToMessageId`..." `forkSession(sessionId, options)`; options `upToMessageId?` (`T:1070`), `title?` (`T:1072`).
- Or [types] `T:2041` `forkSession?: boolean;` "resumed sessions will fork to a new session ID". [page] `P24:agent-sdk_sessions.md:362` `forkSession: true,`
- **Caveat:** [types] `T:1043` "Forked sessions start without undo history" (for the function).
- The program adds: switching the live query to the new id.

Firmness: public.

## 10. /btw

**Verdict: Direct route, but undeclared.**

- [SDK code] `JS:268` `async askSideQuestion(e,t){... this.request({subtype:"side_question",question:e,...history...})...return r.response===null?null:{response:r.response,synthetic:...` Takes a question and optional earlier side exchanges; returns the answer.
- [types] the only trace: `T:6241` "Progress for a long-running client-originated control_request (currently only side_question)". There is no request or method type.
- [page] what `/btw` does: `P24:interactive-mode.md:687` "ask a question about your current work without adding to the conversation history"; `:719` it "sees your full conversation... but has no tools."

Public fallback (inferred): a second `query()` with `resume`, `forkSession: true`, `persistSession: false` (`T:2157`) and no tools. Costs a full model turn on a copy.

Firmness: undeclared; could change without notice (inferred).

## 11. /diff

**Verdict: Buildable from parts.**

- [page] `/diff` is the git working tree plus per-turn views: `P24:interactive-mode.md:638` "You see the edits Claude has made so far alongside anything else you haven't committed." and `:645` "These turn views come from Claude's file edits rather than from git, so a change Claude makes through a shell command appears only under `Current`".

Parts:
- Working tree: the program runs `git diff` itself.
- Claude's edits: [types] `TT:3606` `structuredPatch: {` and `TT:3621` `gitDiff?: {` in `FileEditOutput` (`TT:3586`); same for `FileWriteOutput` (`TT:3638-3665`).
- Counts since a prompt: `rewindFiles(id, { dryRun: true })` returns `filesChanged`, `insertions`, `deletions` (`T:4208-4215`).
- The program adds: collecting the patches per turn, the view.

Note: [page] `P24:interactive-mode.md:643` the panel is a built-in mod, `cc-plugin-diff`; mods do not draw under the SDK (see 21).

Firmness: public.

## 12. /export

**Verdict: Buildable from parts.** An undeclared `exportConversation()` may do it in one call.

- [types] `T:1122` `getSessionMessages(...)` (`includeSystemMessages` for system rows).
- The program adds: rendering to plain text, writing the file, the clipboard.
- [page] `P24:commands.md:113` "Export the current conversation as plain text."
- Shortcut: [SDK code] `JS:270` `async exportConversation()` (undeclared, no types, output format unknown).

Firmness: `getSessionMessages` is public. Never parse the `.jsonl` yourself (`P24:sessions.md:299`, format "internal").

## 13. /plugin

**Verdict: Buildable from parts.**

- Load a local folder for this session: [types] `T:2410` `plugins?: SdkPluginConfig[];`
- Reload after a change: [types] `T:3836` `reloadPlugins(options?: {` returns "the refreshed commands, agents, plugins, and MCP server status".
- What is loaded and what failed: `plugins` and `plugin_errors` on the init message (`SDKSystemMessage`, after `T:7440`).
- Install, remove, switch: run the CLI. [page] `P24:cli-reference.md:51` "`claude plugin` | Manage Claude Code plugins." `P25:plugins_install.md:364-366` `claude plugin disable` / `enable` / `uninstall`.
- Marketplaces: [page] `P25:plugins_install.md:215` "From your shell, `claude plugin marketplace add` takes the same sources."; `:408` `claude plugin marketplace remove <name>`.
- Machine-readable: [page] `P25:changelog.md:8496` "Added `--json` to `claude plugin install`, `uninstall`, `update`, `enable` and `disable`..."
- Settings keys: [types] `T:9213` `enabledPlugins?: {`, `T:9229` `extraKnownMarketplaces?: {`
- The program adds: the whole manager screen, confirmations, then `reloadPlugins()`.

Not read: the plugin CLI reference page (not in the snapshots), so I don't know which list commands exist for marketplaces.

Firmness: all public or documented CLI.

## 14. /sandbox

**Verdict: Buildable from parts.** An undeclared `getSandboxDialog()` exists with no types.

- Set for a session: [types] `T:2611` `sandbox?: SandboxSettings;`; mid-session `applyFlagSettings` (`T:3669`).
- Read effective settings: `getSettings()` ([SDK code] `JS:268`, undeclared; request doc [types] `T:5136` "Returns the effective merged settings and the raw per-source settings.") or `resolveSettings()` (`T:4145`, `@alpha`). Settings key: `T:10563` `sandbox?: {`
- Save a change: the program edits the settings files (inferred; `updateSettings()` allowlist has no sandbox key, see 2).
- Care: [types] `T:2553` "`failIfUnavailable` defaults to `true`" when the option sets `enabled: true`.
- [page] `P25:sandboxing.md:82` "To turn on Bash sandboxing, run `/sandbox` in Claude Code and choose a sandbox mode."

Shortcut: [SDK code] `JS:270` `async getSandboxDialog(e)` (undeclared, shape unknown; may carry dependency status, inferred from the name only).

Not checked: whether a sandbox change applies mid-session. `sandbox` is not in the lists at `P24:agent-sdk_typescript.md:806-812`.

## 15. /tasks

**Verdict: Direct route** (public for list and stop).

- List: [types] `T:4557` "The full set of live background tasks, emitted whenever membership changes"; `T:4559` `SDKBackgroundTasksChangedMessage`, "REPLACE semantics: swap your set for this payload."
- Detail and end: `task_started` (`T:7615`), `task_progress` (`T:7580`), `task_updated` (`T:7670`), `task_notification` (`T:7522`, has `output_file`, `summary`).
- Stop: [types] `T:3971` "Stop a running task." `T:3974` `stopTask(taskId: string): Promise<void>;`
- Send to background: `T:3989` `backgroundTasks(toolUseId?)`.
- Shell output: [types] `T:5143` "Reads the end of one background shell or Monitor task's output: at most the last 8 KiB... the same tail the terminal's /tasks detail view reads." Method [SDK code] `JS:268` `getTaskOutput` (undeclared).
- Subagent transcript: `listSubagents` (`T:1417`), `getSubagentMessages` (`T:1159`).
- Set this: [types] `T:2139` `perTaskStopAffordance?` — without it, "an interrupt kills background tasks" (doc above).

Gap: the list is of **live** tasks. `/tasks` also shows finished subagents (`P24:commands.md:184`); the program keeps those itself from the messages (inferred).

## 16. /workflows

**Verdict: Buildable from parts.** Running runs are visible; finished runs across sessions, and pause or resume, have no route.

- A run is a task: [types] `T:7646` "meta.name from the workflow script (e.g. 'spec'). Only set when task_type is 'local_workflow'." `T:7648` `workflow_name?: string;`
- Progress and stop: `task_progress`, `task_notification`, `stopTask()` (see 15).
- Run id and files: [types] `TT:4366` `WorkflowOutput` with `runId`, `transcriptDir`, `scriptPath` (the Workflow tool's result).
- [page] `P24:workflows.md:354` "Claude Code writes the run's script to a file under your session's directory in `~/.claude/projects/`."
- Pause/resume: no control request found. [page] `P24:workflows.md:390` "ask Claude to relaunch the workflow with the same script." Input `resumeFromRunId` at `TT:2872`.
- No per-phase or per-agent view in the types (searched `phase`, `workflow_progress` in `sdk.d.ts`: nothing relevant).
- The program adds: a store of past runs, and the run view.
- [page] `P24:workflows.md:501` workflows are available in "the Agent SDK". `:196` the Workflow call goes through normal permission evaluation.

Firmness: task messages public. Anything read from the session folder is undocumented layout (inferred).

## 17. agent teams

**Verdict: No route.**

- [page] `P24:agent-teams.md:68` "Spawning teammates also requires an interactive session. In non-interactive mode with the `-p` flag, including Agent SDK sessions, Claude doesn't spawn teammates, and a subagent that Claude names runs as an ordinary subagent even with agent teams enabled."
- [page] `:19` "Agent teams are experimental and disabled by default."
- [page] `P25:desktop.md:1599` Agent teams "are available in the CLI, not in Desktop."
- The types still mention teammates (`T:11896` `TeammateIdleHookInput`, `T:11422` `teammateMode`); these do not contradict the page (inferred).

## 18. waiting out a usage limit

**Verdict: Buildable from parts.** The program gets the reset time and does the waiting, or has Claude Code wait with an environment variable.

**What the stream says**
- [types] `T:6984` `SDKRateLimitEvent` (`type: 'rate_limit_event'`), "emitted when rate limit info changes."
- [types] `T:6998-7000` `status: 'allowed' | 'allowed_warning' | 'rejected';` `resetsAt?: number;` then `rateLimitType?: 'five_hour' | 'seven_day' | ...`. The unit of `resetsAt` is not stated (inferred: Unix seconds).
- The page's copy of this type has no `rateLimitType` (`P24:agent-sdk_typescript.md:6196-6212`).
- The stopped turn: [types] `T:4452` `error?: SDKAssistantMessageError;` on assistant messages, one value `'rate_limit'` (`T:4543`); `T:7222` `api_error_status?: number | null;` on the result.
- Text: [page] `P24:errors.md:1222` "You've hit your session limit · resets 3:45pm". Prefixes: `T:12048` `USAGE_LIMIT_ERROR_PREFIXES` (`@alpha`).
- Both windows with reset times, on demand: [types] `T:3775` `usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET(...)`, "EXPERIMENTAL: this API is unstable"; `resets_at: string | null` ISO 8601 (`T:5235`).

**Route A: the program does it.** Keep the message, show the time from `resetsAt`, run a timer, send it again (inferred).

**Route B: Claude Code waits.** Set `CLAUDE_CODE_RETRY_WATCHDOG=1` in `env`.
- [page] `P24:env-vars.md:424` "Set to `1` for unattended sessions. Keeps retrying `429` and `529` capacity errors past `CLAUDE_CODE_MAX_RETRIES`."
- [types] `T:4431-4436` on `api_retry`: "Present only while the retry waits for the account's usage limit to reset... resets_at is when the limit resets, in unix seconds. One wait lasts at most six hours, so a retry can come before resets_at and be refused again." `usage_limit?: { rate_limit_type?: string; resets_at: number; };`
- [page] `P24:headless.md:308` needs v2.1.348 or later.
- [page] caps: `P24:errors.md:895` `CLAUDE_CODE_RETRY_WATCHDOG_MAX_USAGE_LIMIT_WAIT_MS`.

**The terminal's own wait is not offered here**
- [page] `P24:interactive-mode.md:767` "Automatic continue is on by default in interactive sessions signed in with a claude.ai subscription."
- [page] `:814` "**Background sessions and `-p` runs**: the menu row isn't available."
- [page] `P24:workflows.md:425` "A run doesn't pause in non-interactive mode with `claude -p` or the Agent SDK".
- Setting `autoContinueAtUsageLimit` exists (`T:11388-11390`). That it does nothing under the SDK is inferred; Desktop is the open case (below).

**What Claude Code for Desktop does**
- [page] `P25:errors.md:1237` "the session-limit card offers an **Auto-continue when limits reset** checkbox. When it's checked, the Desktop app retries the interrupted turn after the reset and shows the retry time on the card. To turn automatic continue off, uncheck the checkbox, and also turn it off in the CLI."
- [page] `P25:desktop-changelog.md:2926` (2026-08-17) "Changed auto-continue after the 5-hour usage limit to be on by default: sessions left open resume when the limit resets."
- [page] `:2390` (2026-09-08) "Added automatic sending for messages held after you hit your 5-hour limit: they now send when the limit resets..."
- [page] `P24:workflows.md:419-429` in Desktop's Code tab workflow runs also pause, if the reset is within 24 hours.
- Whether Desktop's waiting is in the app or in Claude Code: no line says.

## 19. custom status line

**Verdict: Buildable from parts.** The program runs the user's `statusLine` command and feeds it the JSON.

- Read the setting: [types] `T:9158` `statusLine?: { type: 'command'; command: string; padding?: number; refreshInterval?: number; ...`. Get it via `resolveSettings()` (`T:4145`, `@alpha`) or `getSettings()` (undeclared).
- What to feed: [page] `P24:statusline.md:188-236` "Claude Code sends the following JSON fields to your script via stdin".
- When to run: [page] `:147-159` (session start, each new assistant message, `/compact`, mode change, timer, reset time); `:160` 300 ms debounce, cancel an in-flight run.
- Width: [page] `:174` `COLUMNS` and `LINES` environment variables. Output may use ANSI colours and OSC 8 links (`:169-170`), which the program must render.
- Trust: [page] `:1171` "Until you accept the workspace trust dialog, the status line stays blank." The program must apply its own trust check (inferred). Also honour `disableAllHooks` / `allowManagedHooksOnly` (`P24:statusline.md:1126-1127`).

Where the fields can come from:
- model, cwd, version: init message. `session_id`: any message.
- `transcript_path`: [types] `T:195` `transcript_path: string;` on every hook input.
- context window: `getContextUsage()` (`T:3755`).
- rate limits: `usage_EXPERIMENTAL...` (`T:3775`) or `rate_limit_event`.
- cost and lines changed: `total_cost_usd` on the result, or the experimental usage call's `session` (`T:5201-5215`).
- Program must work out itself: git worktree, repo, PR fields (inferred). `vim.mode` does not apply.
- I did not match every field one by one; `prompt_cache` and `exceeds_200k_tokens` in particular are unchecked.

Firmness: the input JSON is documented. A user script that reads `transcript_path` meets an internal format.

## 20. terminal session picker

**Verdict: No documented route.** Anthropic says SDK conversations are left out. One undocumented lever exists (below).

**What the pages say**
- [page] `P24:sessions.md:151` "Claude Code leaves sessions created with `claude -p` or the Agent SDK out of the session picker and out of `claude --continue`. You can still resume one by passing its session ID to `claude --resume <session-id>`."
- [page] `P24:cli-reference.md:91` "`--continue`... Skips sessions created with `claude -p` or the Agent SDK"

**The lever: `CLAUDE_CODE_ENTRYPOINT`**
- [SDK code] `JS:264` and `JS:272`: `if(!u.CLAUDE_CODE_ENTRYPOINT)u.CLAUDE_CODE_ENTRYPOINT="sdk-ts"`. The SDK sets it only if it is not already set. So a value in the `env` option (`T:1990`) or inherited from the parent process survives.
- [SDK code] `JS:74` `iVe=new Set(["sdk-cli","sdk-ts","sdk-py"])`; `JS:65` `function SG(e,t){let n=ql(e,"entrypoint")??...;if(n&&iVe.has(n))return!0;` — the SDK's own list treats only these three entrypoints as "programmatic" (plus nested and daemon sessions). It reads the value from the start of the file.
- [types] `T:1388-1393` names the same three and says passing `false` gives "parity with terminal `/resume`".
- So (inferred): `env: { ...process.env, CLAUDE_CODE_ENTRYPOINT: "<something else>" }` would put the conversation in the terminal picker. This fits the sighting of Desktop conversations with `claude-desktop`.
- Not known: whether the `claude` binary's picker uses the same rule, and whether it rewrites the value. Not run.
- Not in the pages: searched `CLAUDE_CODE_ENTRYPOINT` in P24 and P25, no hits. No `entrypoint` field in `Options`.

Risks: the SDK code treats `claude-desktop` specially (`JS:272` `rpe=U?.CLAUDE_CODE_ENTRYPOINT==="claude-desktop"||...`), and the value feeds other behaviour in the SDK. Copying Desktop's value means claiming to be Desktop. That is Daniel's call, and a probe should come first.

**Related**
- Inferred from "start of the file": a conversation begun in the terminal stays listed after the program resumes it (matches `P25:desktop.md:1529`); one begun by the SDK with `sdk-ts` stays hidden even after a terminal resume.
- [types] the doc above `T:1990`: `env` "REPLACES the subprocess environment entirely", so spread `process.env` into it.
- [page] `P24:sessions.md:145` `CLAUDE_CODE_FORCE_SESSION_PERSISTENCE=1` is about sessions started inside another Claude Code session, **not** about SDK sessions. A program launched from inside Claude Code inherits that marker (`P24:errors.md:6435`).

## 21. mods

**Verdict: No route** for what a mod draws. Its hooks still run.

- [page] `P25:plugins_mods_overview.md:200` columns "Where you run Claude Code | Hooks run | What the mod draws appears"; `:207` "`claude -p` and the Agent SDK | Yes | No".
- [page] `:203` Desktop's Code tab: draws, "except elements the elements table marks terminal-only". So Anthropic's own app renders them; how is not documented for SDK programs.
- [page] `:211` "A mod that draws can check which app it's running in, and fall back to a line in the transcript or a command's text reply where nothing draws."
- Searched `sdk.d.ts` for `mod`, `mods`: no message or method that hands a host what a mod draws.

## 22. a command typed and sent anyway

**Verdict: Buildable from parts.** The program knows which commands exist and work; it must catch the others itself.

**What Claude Code does**
- Built-in that can't run here: [page] `P24:agent-sdk_skills.md:176` "returns `/theme isn't available in this environment.` as the result without a model turn."
- Unknown name: [page] `:174` "Claude Code sends the prompt to Claude as an ordinary message, with a note that the command didn't run, so the query spends a model turn and returns Claude's reply. Before v2.1.274... `Unknown command`".
- Same on the errors page: `P24:errors.md:4362` and `:4370`. Only an interactive terminal answers `Unknown command: /hepl. Did you mean /help?`.
- Exception: a first word starting with punctuation, or a path like `/var/log/syslog`, is just a message (`P24:errors.md:4372`).

**What the program is told**
- [types] `T:7435` `slash_commands: string[];` on init.
- [types] `T:7437-7439` "Subset of slash_commands whose UX is bound to the local terminal (e.g. exit, statusline). Phone/remote UIs should hide these from command menus; desktop surfaces may keep them." `terminal_slash_commands?: string[];`
- [types] `T:3726` `supportedCommands(): Promise<SlashCommand[]>;`; rows have `name`, `description`, `argumentHint`, `aliases`, `builtin` (`T:11520-11542`). Changes arrive as `commands_changed` (`T:4607-4612`).
- [page] `P24:agent-sdk_skills.md:133` "Commands that need an interactive terminal, such as `/theme` and `/terminal-setup`, don't appear in the list."
- **No list of the built-ins that exist but don't work here** (searched `sdk.d.ts` for such a field: none). `terminal_slash_commands` is a part of the advertised list, not of the missing ones.

**The program adds**
- Match a typed `/name` against the list (with `aliases`) and handle everything else itself, before sending.
- To stop dispatch altogether: [types] `T:2210-2236` `verbatimPrompts?: boolean;` "no `@path` file-mention expansion and no slash-command dispatch" (side effects: attachments are delayed too). Per message: `client_composed: true`.

**Command output**
- [types] `T:6580-6590` `SDKLocalCommandOutputMessage`.
- But [page] `P24:agent-sdk_typescript.md:6221` "Claude Code doesn't emit this message type... its output arrives as an `SDKAssistantMessage`." Types and page disagree on whether to expect it.

Of the names in this report: which of `/status`, `/permissions` and so on are in `slash_commands` for an SDK session is not knowable by reading; it needs one `initialize` probe. The earlier research file says seven answered "isn't available" (unchecked, not counted).

## Not read

- The `claude` binary. It would show whether 2.1.358 answers the undeclared requests and what they return.
- `bridge.d.ts`, `browser-sdk.d.ts`, most of `sdk-tools.d.ts`.
- Pages not in the snapshots: `memory.md`, plugin CLI reference, settings for sandbox reference.
- Most of the P24/P25 pages beyond targeted searches.
- T3 Code and Orca (other scouts).
