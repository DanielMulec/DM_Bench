# T3 Code: what it changes on the user's machine

Clone `fa1b6d7f` (Thu Dec 24 10:56:54 2026 +0100). Version 0.1.17 (`apps/server`, `apps/desktop`, `apps/web`).
**Everything here is read, not run.** "Inferred" marks my own conclusion.
Tests, fixtures, generated code and translations are not counted as behaviour (translations were searched only for UI wording).

Path shorthands:
- `S/` = `apps/server/src/`
- `A/` = `apps/server/src/orchestration-v2/Adapters/`
- `Snap/` = `references/snapshots/2026-12-24/harness-extension-points/` (vendor docs, in DM Bench)
- `codex:` = `references/codex/` clone `def35dc` (Codex's own source)

## 1. Trust question of its own

**Verdict: Not found. T3 Code asks no "do you trust this folder?" and shows no list of a folder's hooks or MCP config.**

Searched `apps/{server,desktop,web,mobile}/src` and `packages/*/src` for `do you trust`, `trust (this|the) folder`, `trustFolder|folderTrust|projectTrust|workspaceTrust`: no hits. `hasTrustDialogAccepted`, `trust_level`, `trustedFolders`, `enableAllProjectMcpServers`: zero hits in the whole clone. UI strings searched for `trust`: only pairing and certificate texts.

It does gate some things that run repo code:
- Repo `worktreeLayout` commands need approval. `docs/user/multi-repo-projects.md:82`: "T3 Code prompts you to approve the exact `create` and `remove` command strings".
- Git push hooks below Full access. `docs/user/permission-modes.md:24`: "T3 Code prompts you every time".
- Worktree setup scripts: `docs/user/t3-json.md:73`: "Skipped for agent-initiated worktrees below **Full access**."

For two other harnesses it handles trust itself:
- Muse: T3 answers for the user. `packages/provider-muse/src/server/sdk.ts:146`: `args.push("--trust-workspace");` (non-read-only runs).
- Pi: it warns after Pi skips an untrusted folder (section 7).

## 2. Claude Code: which settings load

**Verdict: Agent SDK `query`, with no `settingSources` in chat sessions, so user, project and local settings all load, including the folder's hooks and `.mcp.json`. Nothing about trust is passed or written.**

- `A/ClaudeAdapter.ts:2900` `makeClaudeQueryOptions` builds the options. It sets no `settingSources`.
- The only `settingSources` in that file is a settings *read*, not the session: `A/ClaudeAdapter.ts:6983`: `settingSources: customHome ? ["project", "local"] : ["user", "project", "local"],`
- Effect of omitting it (from docs; SDK 0.3.326 is not installed in the clone). `Snap/claude_agent-sdk_typescript.md:1371`: "`query()` loads the same filesystem settings as the Claude Code CLI: user, project, and local."
- Effect in an untrusted folder (docs). `Snap/claude_permissions.md:913`, `.mcp.json` under the SDK: "Connected without asking, approved or not." Line 909: hooks in settings files are "Used".
- The same docs (line 910) say project `permissions.allow` rules are **not** used in a never-trusted folder.

Binary: the user's own `claude`.
- `A/ClaudeAdapter.ts:3082`: `? { pathToClaudeCodeExecutable: input.settings.binaryPath }` (defaults to `claude`)
- `pnpm-workspace.yaml:179`: "The SDK always receives the user's Claude executable, so its bundled binaries are unused."

Variables:
- `CLAUDE_CONFIG_DIR` is set only if the user enters a custom path. `S/provider/Drivers/ClaudeHome.ts:44`: `if (homePath.length === 0) return resolvedBaseEnv;` and `:49`: `CLAUDE_CONFIG_DIR: resolvedHomePath,`
- Also set: `CLAUDE_CODE_ENTRYPOINT: "t3-code"` (`ClaudeHome.ts:81`), `CLAUDE_CODE_MCP_APPS_HOST: "1"` (`:84`).

T3's own helper runs are locked down, unlike chat:
- Status probe: `S/provider/ClaudeProvider.ts:283`: `{ disableAllHooks: true }`; `:306` `persistSession: false`; `:314` `mcpServers: {}`.
- Title and commit text (`claude -p`): `S/textGeneration/ClaudeTextGeneration.ts:295`: `disableAllHooks: true,`

## 3. Writes into the harnesses' own configuration

**Verdict: No writes found to the harnesses' settings, MCP or hook files. It does write conversation and memory files, and passes some "remember" answers to Codex.**

Not found: writes to `~/.claude.json`, `~/.claude/settings.json`, `.claude/settings.local.json`, `~/.codex/config.toml`, `~/.pi/` settings, `~/.gemini/`, `.mcp.json`. Searched every file with `writeFile|rename|symlink|copyFile` in `S/`, `apps/desktop/src`, `packages/*/src` for those paths and home variables, and checked the write calls in the matches. Also searched `mcp add`, `config/value/write`, `configBatchWrite`, `plugin/install`: none.
- MCP files are read only. `docs/user/tools.md:17`: "T3 Code never changes those" files.
- Claude "always allow" is kept to the session. `A/ClaudeAdapter.ts:5526`: `destination: "session",`

Writes that do happen (no confirmation prompt seen for any):
- **Claude auto-memory, on rewind.** Puts back or deletes notes under `~/.claude/projects/*/memory/` that the removed turns wrote, if unchanged since. `A/ClaudeAdapter.ts:16094`: `yield* restore.restore === null` (then remove, else write); called at `:19081`. No mention found in `docs/user` or UI strings.
- **Claude transcripts, background compaction** (a Labs setting): rewrites, appends to and deletes copied transcripts. `A/ClaudeAdapter.ts:18010`, `:18390`, `:18057`: `yield* fileSystem.remove(copy.path);`
- **Session titles**, automatically. `A/ClaudeAdapter.ts:2354`: `subtype: "rename_session",`; `A/CodexAdapter.ts:3055`: `.request("thread/name/set", ...)`.
- **Codex archive** (some idle-unload paths for delegated child threads). `A/CodexAdapter.ts:10729`: `client.request("thread/archive", ...)`.
- **Codex MCP "Always allow"**, on the user's click. For third-party servers T3 sends `persist` to Codex: `S/provider/CodexMcpElicitation.ts:357`: `...(persist ? { _meta: { persist } } : {}),`. Inferred: Codex then saves it in its own config. For T3's own tools it is stored in T3's settings (`A/CodexAdapter.ts:7855`).
- **Codex shadow home** (only for an extra account the user configures): creates folders in the shared `~/.codex`. `S/provider/Drivers/CodexHomeLayout.ts:443`: `makeDirectory(path.join(layout.sharedHomePath, directory)),`

## 4. Codex trust

**Verdict: T3 neither sets nor blocks project trust. Codex itself can write it when T3 starts a thread, depending on the user's own Codex config. `CODEX_HOME` stays the user's by default.**

Start: `codex app-server`. `S/provider/codexLaunchArgs.ts:27`: `return ["app-server", ...` with `-c thread_unload_delay_secs=0` and the user's launch arguments. `A/CodexAdapter.ts:2426`: `input.settings.binaryPath || "codex"`.
Per-thread `config` overrides (MCP servers, compaction, effort, shell variables) contain no trust or sandbox key.

`CODEX_HOME`: `A/CodexAdapter.ts:2424`: `...(input.settings.homePath ? { CODEX_HOME: input.settings.homePath } : {}),`. It changes only for a user-set path, a second-account shadow home, or the "ChatGPT account" connection mode (`S/provider/Drivers/CodexDriver.ts:217`; extra instances of that mode get a shadow home under T3's state folder).

Trust written by Codex:
- `codex: codex-rs/app-server/src/request_processors/thread_processor.rs:1670`ff: on `thread/start` with a `cwd`, no trust level yet, and permissions that can write there, it calls `set_project_trust_level(... TrustLevel::Trusted)` (`:1682`).
- T3's `thread/start` (`A/CodexAdapter.ts:10259`) sends `cwd` but no sandbox. The sandbox goes later with `turn/start`.
- Inferred: trust is written only if the user's `config.toml` or launch arguments already give write access at thread start. T3's Full access default (`packages/contracts/src/providerPolicy.ts:32`) does not by itself trigger it. The user's installed Codex may differ from the clone.

## 5. Conversation files and retention

**Verdict: Claude, Codex and Pi files stay where the harness puts them; Antigravity's are moved into T3's folder. No retention setting is changed.**

- Claude and Codex: homes are unchanged by default (sections 2 and 4).
- Pi: T3 adds no `--session-dir` to chat launches (`packages/provider-pi/src/server/mcpInjection.ts:280`: `"--mode",` then `rpc`, optional `--session`). Temporary copies use one.
- Antigravity: `S/provider/antigravityAuthSupport.ts:254`: `GEMINI_HOME: profile.geminiHome,`; `:211`: `path.join(stateDir, "providers", "antigravity", key)`.
- `cleanupPeriodDays`: **earlier reading confirmed.** `rg -uu --hidden -i cleanupPeriod .` over the whole clone: zero hits. `cleanup_period|cleanup-period`: zero.
- Instead T3 keeps its own usage numbers. `docs/user/usage.md:14`: "92 days by default (preserving Claude history after Claude's 30-day cleanup)". These are usage records, not transcripts.

## 6. Self-update of a harness

**Verdict: Stops self-update only for Antigravity. Uses the user's installed harness where there is one. It installs and updates harnesses, on a click or by an opt-in setting.**

Self-update:
- Antigravity: `S/provider/antigravityAuthSupport.ts:257`: `AGY_CLI_DISABLE_AUTO_UPDATE: "true",`. Removed again for T3's own update run (`S/provider/Drivers/AntigravityDriver.ts:139`).
- Claude: not found. `DISABLE_AUTOUPDATER|DISABLE_UPDATES`: zero hits; `autoUpdates` only reads the release channel.
- Codex: not found (`check_for_update_on_startup`). Pi: not found (`PI_SKIP_VERSION_CHECK`, `PI_OFFLINE`; short-lived runs pass `--offline`).

Install, on "Set up":
- Vendor scripts piped to a shell. `packages/shared/src/vendorCliInstall.ts:8`: `curl -fsSL https://claude.ai/install.sh | bash`; `:14` Codex; `:19` Antigravity. Run at `S/provider/VendorCliInstallation.ts` (`/bin/sh -c`).
- Antigravity falls back to a T3-managed runtime (`S/provider/providerInstallation.ts:131`). The Codex ChatGPT-account mode also uses a T3-managed Codex.

Update:
- "Update now" runs `claude update`, `codex update`, or the package manager.
- Automatic updates are off by default. `packages/contracts/src/settings.ts:1567`: `autoUpdateProviders: ... succeed(false)`. `docs/user/updating.md:45`: a release is installed "once it has been out for a day", when no agent is working.

## 7. Antigravity and Pi (both supported)

**Verdict: Antigravity runs in a private T3 profile that links the user's global files in. Pi runs the user's install with the user's home; T3 leaves Pi's trust to Pi.**

Antigravity (official ACP agent):
- Private `GEMINI_HOME` (section 5). `S/provider/antigravityAuthSupport.ts:493`: "Private GEMINI_HOME isolates credentials and hooks; link global rules, MCP servers and, as a fallback, skills".
- Linked from the real `~/.gemini`: `AGENTS.md`, `GEMINI.md`, `config/mcp_config.json`, rules (`:348`-`350`, symlink at `:558`; copied on Windows, `:615`). The links live in T3's folder. Inferred: a write *through* a link would change the user's file.
- T3 writes its own `settings.json` (auth method) inside the profile.
- Trusted folders: not found (`trust` in the Antigravity source files: only unrelated comments).
- In the project: `docs/user/providers-antigravity.md:39`: "Antigravity creates empty `.gemini/skills` and `.agents/skills` directories in workspaces on start".
- Google-account sign-in forces file token storage, to keep it in the profile instead of the OS keyring: `antigravityAuthSupport.ts:251`: `AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1",`.

Pi:
- `pi --mode rpc` plus T3's extension via `--extension`, a file written into T3's cache folder (`mcpInjection.ts:237`), not `~/.pi`.
- No trust flag is added to chat sessions. `packages/provider-pi/src/server/mcpExtension.ts:349`: "Pi did not load project settings, extensions, skills, prompts, MCP servers or system prompt files ... because the folder is not trusted." The user can add `--approve`.
- One status probe retries with `--no-approve` (`packages/provider-pi/src/server/status.ts:270`).
- Writes to Pi settings or retention: not found.

## 8. Shown to the user

**Verdict: No central place lists what was changed outside the project. There are scattered docs lines, a few in-app notices and approvals.**

- Pi untrusted-folder warning (section 7).
- Install button text, "Installs with the official installer." (`apps/web/src/components/onboarding/WelcomeAgentSetup.tsx:978`).
- Usage history consent: `docs/user/usage.md:13`: "reads an agent's local history only for agents you have turned on and allowed."
- Docs: MCP files never changed (`docs/user/tools.md:17`); Antigravity's separate install and empty folders; `t3` command set up on first launch (below).
- Approvals for repo commands and push hooks (section 1).

Not found: any notice for the memory rollback, transcript copies, Codex trust, or Claude loading a folder's hooks. Searched `docs/user` and `apps/web/src/i18n/translations/en.json` for `trust`, home-folder paths, `config.toml`, `outside the project`, `auto memory`.

## Other changes outside the project seen on the way (not a full sweep)

- Desktop app, first launch of a fresh install: installs the `t3` command, without asking. `apps/desktop/src/app/DesktopCliCommand.ts:751`: `const installed = yield* install;`. On Windows this adds to the user PATH (`:591`). `docs/user/install.md:68`: "sets it up on first launch".
- "Add to PATH" (click) appends to a shell startup file: `DesktopCliCommand.ts:714`: `# Added by T3 Code`.
- Claude in Chrome: turned on automatically if the extension is found. `A/ClaudeAdapter.ts:3034`: `CLAUDE_CODE_ENABLE_CFC: "1"`. This lets Claude act in the user's signed-in browser (`docs/user/providers-claude.md`, "Claude in Chrome").
- In the project's Git data: checkpoint refs. `S/vcs/VcsDriver.ts:15`: `"refs/t3/orchestration-v2/checkpoints"`.
- Worktrees are created under T3's home folder by default (UI string, `en.json:10323`).

## Not settled or not read

- Not run: whether Claude really connects `.mcp.json` under T3 (rests on vendor docs); whether Codex writes trust in a given setup; what Codex does with `persist`.
- Not checked: whether a `t3.json` script can run before the user imports it; Antigravity "always allow" persistence.
- Not read: Cursor/Grok, OpenCode, Kiro, fx, ACP Registry adapters (beyond search hits), Muse beyond the trust flag, `apps/mobile`, `apps/marketing`, `infra`, `native`, and T3's own service, updater and cloud code.
