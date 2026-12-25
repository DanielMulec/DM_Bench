# Orca: what it changes on the user's machine

Orca 1.4.214 (`package.json:3`), commit bcf5e20a (Thu Dec 24 2026). Every claim is read, not run. Tests, fixtures, generated code and translations were not used to judge behaviour (`en.json` only to find UI strings). `M/` = `src/main/`, `S/` = `src/shared/`.

## 1. Trust question of its own

**Verdict: No. By default Orca does the opposite: it accepts the harness's trust question for the user by writing into the harness's config.**

- Default on: `S/settings/default-global-settings.ts:266` "agentWorkspaceTrustEnabled: true,". Rule: `S/agent-launch/permissions/agent-workspace-trust-decision.ts:22` "return globalEnabled !== false && repoDecision !== 'agent-asks'".
- Stated reason: `M/agent-launch/trust/agent-trust-presets.ts:22` "Prewrite workspace trust so first-launch menus cannot consume a drafted URL as input."
- The user can turn it off globally (Settings › Agents) or per project ("Trust project" / "Let agents ask"). Setting text: `src/renderer/src/components/settings/agents/behavior/agent-workspace-trust-copy.ts:16` "Agents launched by Orca skip the trust prompt and load project hooks and settings immediately. Turn off here…"
- Never pre-trusts the home folder or a filesystem root for Claude, Copilot, Qoder, Qwen, Kimi (`M/agent-launch/trust/execution-host-workspace-trust.ts:105` "isTooBroadToPreTrust(form, homeForms)"). Codex, Antigravity and Cursor are exempt, their trust being exact-folder (`:60,66` "codex: false,", "antigravity: false,").
- Orca's only trust dialog of this kind covers its *own* repo scripts (`orca.yaml`), at workspace creation/removal, and shows the script: "Don't run / Run once / Always trust" (`src/renderer/src/components/sidebar/workspace-creation/hook-trust/OrcaYamlTrustDialog.tsx:184-205`).
- With pre-trust off, a harness's own trust question is shown as a card in chat view over the terminal (`S/native-chat/input/native-chat-interactive-prompt.ts:90` "folderTrustTitle: 'Trust this folder?',"; built at `M/runtime/terminal/output/startup-dialog-screen.ts:191`).
- Listing of files that can run code: **Not found** as a trust screen. Settings › Repository › MCP servers lists the repo's `.mcp.json` servers read-only (`docs/site/content/docs/agents/mcp-servers.mdx:59` "**Settings → Repository → MCP servers** lists the host's servers with a switch each…"). No listing of project hooks. Searched `src/renderer/src` for `do you trust`, `trust this folder|repo|project`, `folderTrust`, `\.claude/settings.json`, `\.mcp\.json`, and `trust|hook` in `components/sidebar/project-admission`.

## 2. Claude Code: which settings load

**Verdict: Agent SDK with `settingSources: user, project, local`, so project hooks and `.mcp.json` load; Orca also writes folder trust into `.claude.json`.**

- `M/claude/structured/launch/claude-discovery-options.ts:6` "CLAUDE_DEFAULT_SETTING_SOURCES = ['user', 'project', 'local'] as const"; used at `claude-structured-launch-resolution.ts:71` "settingSources: [...CLAUDE_DEFAULT_SETTING_SOURCES],".
- It runs the user's installed `claude` (`…:274` "pathToClaudeCodeExecutable: command,"; resolved by `claude-structured-child-env.ts:100` "resolveClaudeCommandAsync(options)").
- That the sources therefore load project hooks and `.mcp.json` without asking is Claude Code behaviour, not Orca code. Vendor page copy `references/snapshots/2026-12-24/harness-extension-points/claude_permissions.md:909,913`: hooks "Used"; `.mcp.json` servers "Connected without asking, approved or not. The SDK loads them only when `settingSources` includes project settings."
- Read-only bot runs differ: reply-only sets `strictMcpConfig: true` and `disableAllHooks: true` (`M/claude/claude-structured-read-only-options.ts:63`); they also get no trust write.
- Trust write: `projects[<path>].hasTrustDialogAccepted: true` (`M/claude/configuration/claude-folder-trust-file.ts:62`), for the folder and its git root (`execution-host-workspace-trust.ts:118`), in `~/.claude.json` or the account's `.claude.json`. Chat calls it before spawn (`M/claude/structured/launch/claude-structured-workspace-trust.ts:70`). Comment at `:23-24`: "Claude reads a folder's .claude/settings.json allow rules only once the config it runs under trusts that folder, so a new agent trusts it first".
- No `--setting-sources` for terminal sessions found (interactive CLI; inferred). The only other hit is the model-list probe (`M/claude/model-catalog/claude-model-catalog-probe.ts:161`).
- `CLAUDE_CONFIG_DIR`: set only for extra accounts Orca manages, pointing at `<Orca data>/claude-profiles/<id>/home` (`M/claude-accounts/profiles/claude-profile-homes.ts:17,24`; `claude-config-dir-pin.ts:53` "return { CLAUDE_CONFIG_DIR: resolved }"). Default account keeps `~/.claude`. An inherited value is stripped (`claude-config-dir-pin.ts:8` "Strip inherited account pins…"), though a value in the user's launch env or settings is used (`M/runtime/agent-session/environment/structured-agent-account-home.ts:39` "deps.launchEnv.CLAUDE_CONFIG_DIR?.trim() \|\|").

## 3. Writes into harness configuration

**Verdict: Many. Status hooks and folder trust are written by default without asking; MCP files ask first.**

Status hooks (on by default: `default-global-settings.ts:264` "agentStatusHooksEnabled: true,"), installed at app startup and again around agent launches (`M/runtime/terminal/launch/runtime-agent-launch-preparation.ts:44` "await reconcileManagedAgentHooksForLaunch("):

- `~/.claude/settings.json`: Orca's hooks, plus a `statusLine` if the slot is empty (`M/claude/hook-service.ts:231,235` "installClaudeManagedStatusLine", "writeHooksJson(configPath, nextConfig)"; path `M/claude/hooks/hook-settings.ts:64`).
- Codex `hooks.json` in the home the launch uses (`~/.codex` by default), and Orca **approves its own hooks** in `config.toml` `hooks.state` (`M/codex/app-server/codex-app-server-client.ts:135` "edits: [{ keyPath: 'hooks.state', value, mergeStrategy: 'upsert' }],"; also `M/codex/hooks/installation/codex-hook-install-effects.ts:178`).
- `~/.gemini/config/hooks.json` (`M/antigravity/hook-command.ts:11`), a title/statusLine entry in `~/.gemini/antigravity-cli/settings.json` (`M/antigravity/tui-state-settings.ts:36`), `~/.gemini/settings.json` (`M/gemini/hook-service.ts:50`).
- Pi: extension files in `~/.pi/agent/extensions/` (`M/pi/managed-extensions/titlebar-extension-service.ts:153,118`); a user's file of the same name is left alone (`:112`).
- Scripts in `~/.orca/agent-hooks/` (`M/uninstall/orca-uninstall-cleanup.ts:95` "join(host.homeDir, '.orca', 'agent-hooks')"). Many other harnesses too (registry `M/agent-hooks/installation/managed-agent-hook-registry.ts`).
- New profiles: hooks stay off until onboarding closes, and off if the default surface is chat (`M/agent-hooks/installation/agent-hook-birth-proof.ts:112` "const cli = current.agentDefaultSurface !== 'chat'"); the default is terminal. The per-agent consent question exists in code but is switched off (`S/agent-hook-listener/configuration/agent-hook-consent.ts:35` "AGENT_HOOK_CONSENT_ACTIVE = false"). The user is told afterwards (question 8).

Folder trust (question 1), written at launch:

- Claude `.claude.json`; Codex `config.toml` `trust_level = "trusted"` (question 4); Antigravity `trustedWorkspaces` in `~/.gemini/antigravity-cli/settings.json` (`M/agent-launch/trust/agent-trust-presets.ts:134`); likewise Cursor, Copilot, Qoder, Qwen, Kimi.
- Removed when Orca deletes a worktree: **Codex and Antigravity only** (`M/runtime/workspaces/removal/worktree-removal-agent-trust-cleanup.ts:29-30`). Claude's stays (inferred from that file).

MCP servers Orca manages:

- Claude and Codex chats get them at launch, not by file write (`M/claude/structured/launch/claude-bot-session-options.ts:48` "mcpServers: await claudeServerConfigs(tools.servers)"). Claude chat launch also removes Orca's server names from Claude's `mcp-needs-auth-cache.json` (`M/claude/configuration/claude-needs-auth-cache.ts:133`).
- Grok, Cursor, Droid, `agy` terminal: written into their own MCP file after a consent dialog (`src/renderer/src/components/settings/mcp-servers/McpServerAgentsGroup.tsx:111` "Let Orca edit {{agent}}’s MCP file?").
- "Move to Orca" removes entries from `~/.claude.json` / `config.toml`, keeping a backup; user-initiated (`mcp-servers.mdx:55`).

Also: skills Orca installed earlier are updated silently if untouched (`src/renderer/src/components/skills/freshness/skill-freshness-auto-update.ts:54` "Silently updates each skill's hash-verified Orca copies"; called at `SkillFreshnessNudge.tsx:69`). The docs describe a nudge instead (`docs/site/content/docs/cli/skills.mdx:53-60`).

Into the **project folder**: Gemini chats write `GEMINI.md` (`M/acp/launch/acp-instructions.ts:228` "writeFolderContextFile(cwd, 'GEMINI.md', 'Gemini', text)"); other harnesses get similar files (`.goosehints`, `.hermes.md`, `.kimi-code/AGENTS.md`, `QWEN.md`). Only when there is instruction text (inferred: mainly Bot chats and linked projects). None of DM Bench's four harnesses gets such a file.

## 4. Codex trust

**Verdict: Orca marks the project trusted in `config.toml`, including the user's `~/.codex`; it keeps the user's `CODEX_HOME` for the default account.**

- Start: `codex … app-server` (`M/codex/structured/launch/codex-structured-launch-resolution.ts:291` "args: [...prefixArgs, ...codexOrcaHooksOffArgs(codexHome), ...args, 'app-server'],"). The `-c hooks.state={…enabled=false}` there switches off Orca's own status hooks for chat (`codex-structured-orca-hooks-off.ts:43` "['-c', `hooks.state={…}`]").
- Trust write: `M/codex/trust/project-trust/codex-project-trust-transaction.ts:45` "upsertProjectTrustContent(existing, projectPath, 'trusted')". Files: Orca's mirror home, the account home, **and** `~/.codex/config.toml` (`M/codex/configuration/homes/codex-home-paths.ts:69` "join(agentHome, '.codex', 'config.toml')"). Chat calls it in `M/runtime/agent-session/installation/structured-agent-runtime-metadata.ts:181`; terminals via `M/ipc/pty/spawn/spawn-options-assembly.ts:203`.
- One place forces `untrusted` with `-c`: the model-list probe (`M/codex/structured/catalog/codex-project-config-isolation.ts:63`).
- `CODEX_HOME`: default account leaves it unset (`M/codex-accounts/runtime-home/routing/runtime-home-service-launch.ts:123` "Null leaves CODEX_HOME uninjected"). Extra accounts get their own home. A user with a custom `CODEX_HOME` override is routed to Orca's mirror home (`runtime-home-service-home-routing.ts:117` "Custom CODEX_HOME overrides keep system-default launches on the mirror").

## 5. Conversation files and retention

**Verdict: Claude, Codex (default account) and Pi stay where the harness puts them; Antigravity chats are moved into Orca's own folder. No retention setting is changed.**

- Claude extra accounts: history folders are linked to `~/.claude`, existing entries moved there (`M/claude-accounts/profiles/setup/claude-profile-history.ts:17,36` "'projects'," / "mergeDirectoryIntoLink").
- Codex extra accounts: own home, with history also appearing in `~/.codex` by default (`docs/site/content/docs/settings.mdx:117`).
- Pi: `M/pi/rpc/launch/rpc-launch.ts:137` "Pi stores its own sessions"; no `--session-dir` added.
- Antigravity: each chat runs with `--app-data-dir` set to a per-chat folder under Orca's data, `agy-sessions/` (`M/antigravity/antigravity-session-store-hooks.ts:29`; `agy-stranded-login.ts:240`). Resuming a conversation from `~/.gemini/antigravity-cli` copies it there and then **deletes the original** (`antigravity-session-migration.ts:273` "await fs.rm(mainDb, { force: true })", `:283` brain folder; chosen at `antigravity-session-store.ts:294` "input.moveSource ?? !input.sourceSlotDir"). The delete runs only after the same conversation reopens (`M/acp/launch/acp-session-store-migration.ts:45` "reopenedSame ? launch.commitSessionMigration : launch.discardSessionMigration"). Inferred: `agy` in a terminal then no longer lists it. Not found: a question or notice to the user (searched `en.json` and the docs for "move…conversation").
- Removing an extra Claude or Codex account keeps session history (`src/renderer/src/i18n/locales/en.json:1829` "Your System default login and chat history shared with it stay."; `M/codex-accounts/managed-homes/codex-managed-home-lifecycle.ts:35-42` "KEPT_HISTORY" includes 'sessions').
- Some Orca background runs save no transcript: read-only bot runs `persistSession: false` (`claude-structured-read-only-options.ts:55`), text generation `--no-session-persistence`.
- `cleanupPeriodDays`: **confirmed not changed.** `rg -n --no-ignore -i "cleanupPeriodDays|cleanup_period"` over the clone (without `node_modules`) hits only `src/main/claude/__fixtures__/`. A search for `retention` in `M/claude*`, `M/codex`, `M/pi`, `M/antigravity` showed only Orca's in-memory and lease timing.

## 6. Self-update of a harness

**Verdict: Orca suppresses self-update in some launches, and by default updates a native Claude Code install itself while idle. It uses the user's install first.**

- Env/flags: `S/agent-launch/startup/agent-startup-update-prompt.ts:6-20`: Claude `DISABLE_AUTOUPDATER=1`, Antigravity `AGY_CLI_DISABLE_AUTO_UPDATE=true`, Pi `PI_SKIP_VERSION_CHECK=1`, Codex `-c check_for_update_on_startup=false`.
- Terminal launches get these only when Orca itself types/submits the first prompt (`S/agent-launch/startup/tui-agent-launch-command.ts:209` "args.suppressStartupUpdatePrompt && …").
- Antigravity chat always sets it (`M/antigravity/antigravity-acp-launch-spec.ts:131`). For Claude, Codex and Pi **chat** launches: not found (searched `M/claude/structured`, `M/codex`, `M/pi` for the variable names).
- Orca runs `claude update` (`M/agent-cli-update/agent-cli-update-agents.ts:147`), auto only for the native install at `~/.local/bin/claude`, not if updates are disabled or `CLAUDE_CONFIG_DIR` is set (`agent-cli-auto-update-admission.ts:84-110`). Other harnesses: reminder. Docs: `settings.mdx:113`.
- Own copies: `M/managed-agent-cli/managed-agent-cli-registry.ts:1` "Orca's own copies of agent CLIs, for hosts without the user's own; the user's install always wins." Installed on request, then kept current without asking (`M/runtime/rpc/methods/host-management/managed-runtime-install.ts:265`). Claude and Codex yes; Antigravity no (chat offers to run Google's installer: `docs/site/content/docs/agents/native-chat.mdx:36`).

## 7. Antigravity / Gemini and Pi

**Verdict: Both supported. Antigravity is changed a lot (trust, hooks, moved conversations); Pi gets extension files, no trust write and no moved home.**

Antigravity
- Chat: `agy acp --gemini-dir … --app-data-dir <per-chat slot>`. Google sign-in uses `~/.gemini`; other sign-ins use a home Orca owns (`M/antigravity/antigravity-agy-orca-home.ts:78`).
- Terminal launches pre-trust the workspace (question 3). No pre-trust call for Antigravity chat found (the chat helper takes only `preset: 'claude' | 'codex'`, `M/agent-launch/trust/agent-workspace-trust-spawn.ts:124`).
- Account switching rewrites the machine's shared `agy` login, on the user's Select (`docs/site/content/docs/settings.mdx:133` "**Save current account** remembers the current `agy` login and **Select** switches the machine's shared `agy` login back to it.").
- Updates, conversations: questions 5 and 6.

Gemini CLI
- Chat sets `GEMINI_CLI_TRUST_WORKSPACE=true` when it writes `GEMINI.md` (`M/acp/launch/acp-instructions.ts:229`), independent of the folder-trust setting (inferred: no check there).

Pi
- Chat: `pi --mode rpc`, full access only (`M/pi/rpc/launch/rpc-launch.ts:140,196-197`).
- `PI_CODING_AGENT_DIR` = the user's own agent dir, default `~/.pi/agent` (`rpc-launch-resolution.ts:139`; `M/pi/rpc-runtime-metadata.ts:71`).
- No trust write: Pi has no `preflightTrust` in `S/agent-launch/catalog/tui-agent-config.ts`, and no `--approve` is passed (searched `--approve` in `src/main`, `src/shared`: only Orca's plugin commands).
- Extensions: also installed when a chat starts (`M/pi/rpc/launch/pi-chat-roster.ts:16`).

## 8. Shown to the user

**Verdict: Partly. Hooks are announced after the fact, MCP files ask first, settings describe folder trust; no single place lists all changes.**

- Toast after hooks are set up: "Orca set up CLI hooks so you can see when agents are working, waiting for your input, or done." with "Turn off" (`src/renderer/src/components/agent-hooks/AgentHookNotices.tsx:53,422`). Shown at the first CLI launch of a new profile (or after switching to CLI); existing profiles upgraded without that record: no toast found (inferred from `M/agent-hooks/installation/first-cli-launch-hook-notice.ts`).
- Folder trust: only the settings texts and docs (`settings.mdx:116`). No notice at first launch found (searched `en.json` for "trust" with folder/project/agent).
- Claude auto-update: a card "Get the latest models sooner / Orca installs agent updates where it can, or reminds you." with "Turn off auto-update" (`src/renderer/src/components/agent-cli-update/AgentCliAutoUpdateCard.tsx:64,90,109`).
- MCP: consent dialog (question 3).
- Settings › Advanced › Uninstall Orca lists what it added outside its folders (`M/uninstall/orca-uninstall-cleanup.ts:76` "lists what Orca added outside its own folders"): hooks, CLI command, background service, hook scripts, remote hosts, terminal process. It does **not** list trust entries, MCP entries or skills.

## Seen in passing

- Terminal agents start with permission bypass by default (`S/agent-launch/choices/tui-agent-launch-defaults.ts:62` "DEFAULT_TUI_AGENT_ARGS … = YOLO_TUI_AGENT_ARGS"); e.g. `--dangerously-skip-permissions`. Docs say so (`docs/site/content/docs/agents/supported.mdx:19`).
- Outside harness config, the uninstall list shows an `orca` command, a background service and a terminal daemon.

## Not settled or not read

- How each harness reacts to what Orca writes (not run). Whether Pi RPC loads project files without trust, and whether the Antigravity chat needs folder trust: not answered by Orca code read here.
- Not read: WSL and SSH/remote write paths (only noticed they exist), `mobile/`, `cloud/`, `native/`, plugins. Harnesses other than Claude, Codex, Antigravity/Gemini, Pi only where they showed up.
