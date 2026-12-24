# Modules, plugins and client state in T3 Code and Orca

Findings gathered on 24 December 2026 while resolving the wayfinder ticket [What a module is and what keeps modules apart](https://github.com/DanielMulec/DM_Bench/issues/9). This branch is never merged.

Four parts, each marked by how its facts were obtained:

1. **T3 Code, read**: a subagent's reading of the clone under `references/t3code`. Nothing was built or run.
2. **Orca, read**: a subagent's reading of the clone under `references/orca`. Nothing was built or run.
3. **Orca's plugins, observed**: a subagent ran the installed Orca 1.4.299 on Daniel's Mac with Orca's own example plugins and reported what happened. Its evidence files (screenshots, process lists, command output) are local only, under `references/snapshots/2026-12-24/orca-plugin-probe/`.
4. **How Orca stores its built-in parts**: read from the source, plus the file and table names in the installed app's data folder. No contents were read.

Parts 1 and 2 are unreviewed apart from the citations listed here, which were opened again in the main session and held: `t3code/apps/server/src/provider/builtInDrivers.ts:31-42`, `t3code/docs/internals/03_providers.md:22-26`, `t3code/CONTRIBUTING.md:24-28`, `t3code/docs/internals/18_client-parity.md:27-31`, `t3code/vite.config.ts:48-60`, `zustand` and `@effect/atom-react` in T3 Code's `package.json` files, `orca/src/main/plugins/workers/parent-process/plugin-host-process.ts:50-65`, and the `execution` and `contributes` rows of `orca/docs/reference/plugin-manifest.md`. The counts in both reports are estimates from searches. Before a decision rests on any other claim, open the source it cites.

Also read in the main session: T3 Code patches three packages of the Effect family (`t3code/pnpm-workspace.yaml:279,313-315,326-327`). `effect@4.2.0` gets the MCP Events extension (SEP-3415) on `effect/ai` "until Effect ships it", with a newer key type (RFC 9964) in its crypto and JWT modules; `@effect/platform-node-shared` gets a process starter that accepts a spawn function, "so Windows launches can run on worker threads"; `@effect/vitest` has its imports moved to `vite-plus/test`. None of the three touches the runtime, RPC or atoms.

Observed in the main session from each program's `--help`: both apps ship a command line that controls the running app (`t3 thread`: "Start, message, and read threads on the running server"; `orca agent-context`: "Print the machine-readable command schema for agents").

## Part 1. T3 Code, read

## T3 Code: modules, plugins, client state

Clone at `fa1b6d7`, depth 1 (`git rev-list --count HEAD` = 1). Paths are relative to `references/t3code`. Read-only; nothing built or run.

### A. Units of code

Globs: `apps/*`, `apps/mobile-nitro/Modules/*`, `evals`, `infra/*`, `oxlint-plugin-t3code`, `packages/*`, `scripts` (`pnpm-workspace.yaml:1-8`). A search for `"description"` in app, package and infra manifests found none, so some one-liners below follow names and export keys. `.repos/` is vendored reference code that must not be imported (`AGENTS.md`, "Where code lives").

**Apps** (none declares `exports`):
- `server`, published as `t3`: WebSocket server, orchestration, providers, checkpoints (`apps/server/package.json:2`, `docs/internals/01_architecture.md:10-11`)
- `web`: React/Vite UI; `desktop`: Electron wrapper; `mobile`: React Native; `mobile-nitro`: its successor; `marketing`: site; `docs`: docs site (`AGENTS.md` "Where code lives"; names at each `package.json:2`)
- `mobile-nitro/Modules/*`: 8 native modules with `"."` → `src/index.ts` (e.g. `T3Terminal/package.json:10`). `mobile/modules/*`: native modules, outside the workspace globs.

**Packages** (export-key count in brackets):
- `contracts` [85]: wire schemas; one subpath per file, no root (`packages/contracts/package.json:9-95`)
- `shared` [211]: runtime utils, subpaths, no barrel (`AGENTS.md`; `packages/shared/package.json:5`)
- `client-runtime` [280]: connection and domain state for web and mobile (`01_architecture.md:12-15`)
- `provider-core` [49]: adapter and driver interfaces, `./client`, `./server/*` (`packages/provider-core/package.json:6-13`)
- `provider-{pi,cursor,opencode,muse,fx,kiro,acp,acp-registry}` [4–13]: one integration or protocol each, `./client`, `./settings`, `./server*` (`provider-pi/package.json:5-11`)
- `provider-testing` [7]: adapter harness and contract (`package.json:6-10`)
- `source-control-*` [1–14]: forge drivers, split `./shared/*` and `./server/*` (`source-control-github/package.json:5-8`)
- `source-control-definitions`, `secret-provider-definitions` [1]: `./registry` (each `package.json:6`)
- `secret-provider-{core,onepassword}` [3, 2]; `issue-tracker-{jira,linear}` [1, 2]
- `effect-acp` [8], `effect-codex-app-server` [6]: protocol clients (`package.json:6-10`)
- `ssh` [5], `tailscale` [1], `audio-cpp` [1], `terminal-ghostty` [8, incl. `./vendor/*` at `:13`]

Only `tailscale` and `audio-cpp` have a `src/index.ts` (`git ls-files` for `*/src/index.ts`). **Others:** `infra/{relay,state-key,task-cache}` (tunnel relay, shared KMS key, build cache; `infra/state-key/alchemy.run.ts:8-9`), `evals` (`evals/README.md:3`), `scripts`, `oxlint-plugin-t3code`.

### B. Enforcement

Tooling is Oxlint via `vite.config.ts` (plus JS plugins at `:454`), Knip and TypeScript. CI runs `knip:check` and `vpr check` (`.github/workflows/ci.yml:104-124`).

**Import rules:**
- Root imports of `@t3tools/client-runtime` and `@t3tools/contracts` are banned: "Import from an explicit … subpath. The package has no root export" (`vite.config.ts:48-84`, applied at `:532`).
- `packages/source-control-*/src/shared/**` may not import react, expo, lucide, client-runtime, or `client/`/`server/`: "Shared forge definitions load on the server and every client; keep UI and server code out." (`:721-755`)
- `apps/server/src/**` and forge `server/**` may not import a forge's `client/` or `@t3tools/shared/*Copy` (`:756-785`).
- Web: no borrowing `components/ui` class recipes (`:706-712`; `RESTRICTED_UI_VARIANT_PATTERNS`).
- Raw RPC access is restricted in client code (`:549`, `:641-673`); raw MCP registration is restricted to one file (`:545`, `:689`).

**Prose only:** "Server code imports only `@t3tools/provider-core/server/*`, contracts, and shared, reaching host capabilities through `ProviderHost` rather than `apps/server`. Client definitions (`./client`) must stay browser- and React Native-safe." (`docs/internals/03_providers.md:21-26`). "Keep raw RPC clients inside `rpc/`" (`AGENTS.md`, "Taste"). "`client-runtime` has no React" (`18_client-parity.md:27`).

**Not found:**
- A rule named for web→server, contracts→anything, or cross-feature imports. I read the whole of `vite.config.ts`.
- dependency-cruiser, eslint-plugin-boundaries, eslint or biome configs (`git ls-files`/`git grep`).
- TS project references (searched tsconfigs for `references|composite|paths`: only `oxlint-plugin-t3code/tsconfig.json:4` composite and `apps/web/tsconfig.json:10` paths).

What else separates packages: `exports` maps and declared `workspace:*` dependencies. Contracts depends only on `effect` (`contracts/package.json:96-102`). `apps/server` lists `@t3tools/web` (`apps/server/package.json:108`); Knip config calls it a build prerequisite (`knip.jsonc`, `apps/server` block). A search for relative or package imports of web/server from `apps/*/src` and `packages/*/src` returned no hits. CodeRabbit is told to hold some paths to the architecture docs (`.coderabbit.config.ts:10-12`).

### C. Plugins / extensions

**No general plugin system for T3 Code itself was found.** Searched plugin|extension|addon|marketplace in docs, server and contracts; the plugin hits are agent CLIs' plugins, Expo/Vite plugins and a GNOME extension. "Architecture overhauls (extensions, plugins, new connection methods)" PRs are auto-closed (`CONTRIBUTING.md:21-28`). No roadmap statement found.

Things that can be added without a rebuild:

1. **Workflows (Labs): user TS/JS loaded into the server.**
   - Files in `~/.t3/workflows/`, watched and hot-reloaded (`docs/user/workflows.md:13-18`).
   - Loaded by dynamic `import()` with a `?n` cache-buster and a Node `registerHooks` resolver for helpers (`apps/server/src/workflows/WorkflowRuntime.ts:132-165`, `:189`, `:236-252`). No worker or child process in this loader.
   - API is globals `T3, Effect, Schema, Option, Duration, Schedule` (`:178-188`). No manifest; the file calls `T3.workflow` or default-exports definitions, shape-checked (`:96-106`).
   - 20 s load deadline (`:114`). A bad file keeps its last good version (`:1-4`).
   - No sandbox or permission model seen in the loader (lines 1-260 read). Saving in the app requires terminal access (`workflows.md:19`); off by default (`packages/contracts/src/settings.ts:1673`).
2. **Desktop custom frontend:** replaces the whole UI from a dev URL or build folder; the window reloads. "runs with your desktop permissions … can … run commands" (`docs/user/custom-frontends.md:3-5`, `:21-28`).
3. **MCP servers:** added in Settings → Tools or `settings.json`; sessions get them at next start (`docs/user/tools.md:3-9`). T3 runs a gateway that starts command servers on demand (`:81-95`).
4. **ACP Registry agents:** installed at runtime; "third-party code" (`docs/user/providers-acp.md:9`); npx/uvx/binary (`packages/provider-acp-registry/src/server/AcpRegistrySupport.ts:471`).

MCP server UI (MCP Apps) is covered in G.

### D. Provider adapters

**Registration** is a static compile-time array, `BUILT_IN_DRIVERS`, with 10 drivers (`apps/server/src/provider/builtInDrivers.ts:31-42`); usage readers have a second array (`:54-64`). Instances are built from settings and reconciled when settings change, without restart (`ProviderInstanceRegistryHydration.ts:156`, `:188`).

**Interfaces:**
- `ProviderDriver<Config,R,UsageR>`: `driverKind`, `metadata`, `configSchema`, `defaultConfig`, `create` (scoped Effect), optional `usage` (`packages/provider-core/src/server/driver.ts:144-155`).
- `ProviderInstance` carries `snapshot`, `orchestrationAdapter`, `textGeneration` (`driver.ts:48-85`).
- `ProviderAdapter` is a `Context.Service` class with capabilities, session opening, etc. (`ProviderAdapter.ts:1126-`).
- Drivers use one Effect service shape many times (`driver.ts:1`).

`ProviderDriverKind` is an open branded slug, not an enum (`packages/contracts/src/providerInstance.ts:17`). Claude, Codex and Antigravity drivers still live in `apps/server` (`builtInDrivers.ts:5-7`); the rest are packages.

**Outside the adapter folder**, using Pi/Kiro as examples:
- `builtInDrivers.ts:12,39`
- `apps/server/package.json:57`
- `packages/client-runtime/src/providerClients.ts:11,45-` and its `package.json:298`
- `apps/server/src/policy/managedProviders.ts:28,54`
- `apps/server/src/settingsSecrets.ts:27,41`
- `packages/contracts/src/settings.ts:2094-2098` (default disabled)
- `contracts/src/model.ts:157-171` (default model)
- `packages/shared/src/serverSettings.ts:62-70`
- `scripts/knip-check.ts:37`, `scripts/release-smoke.ts:46`, `.github/scripts/ci-changes.cjs:59`
- Optional, for usage and history: `contracts/src/usage.ts:16-25`, `agentSessions.ts:5`, `UsageService.ts:72`, `AgentSessionScanner.ts:52`
- Pi only: `apps/server/vite.config.ts:191`

**Literal name comparisons** (`case "x"`, `===`, `!==` over 11 driver names; tests excluded; lines/files; lookup tables not counted):

| Tree | Lines / files |
|---|---|
| server `src` | 100 / 32 (38 in `AgentSessionScanner.ts`) |
| contracts | 3 / 1 (all `grok`, `settings.ts:2113,2129,2158`) |
| web | 59 / 29 |
| client-runtime | 41 / 20 |
| mobile | 31 / 14 |
| shared | 32 / 8 |

These are upper bounds: some hits are not providers (`shared/src/editor.ts:116,138,312`; `ChatComposer.tsx:3681`). Real examples: `Orchestrator.ts:2091-2117`, `terminal/Manager.ts:2211-2236`, `ChatComposer.tsx:3535`. The doc states "Orchestration and clients read declared capabilities, never provider names" (`03_providers.md:3-5`).

### E. Web built-in features

- **Folders** under `apps/web/src/components/` (chat, settings, files, pullRequest, preview, diffs, device, workflows, issue…), with many root-level files and stores too.
- **Routes:** file-based TanStack with `autoCodeSplitting` (`apps/web/vite.config.ts:455`), one route per settings section (`src/routes/_chat.settings.*.tsx`).
- **Right panel:** a closed list `RIGHT_PANEL_KINDS` and `RightPanelSurface` union (`rightPanelStore.ts:23-38`, `:47-124`), rendered by a `switch` (`RightPanelSurfaceContent.tsx:256-458`) with some lazy panels (`:52`). Not a registry.
- **Settings:** typed `SettingsPath` (`components/settings/settingsSearch.ts:22`) with a `Record` of icons (`SettingsSidebarNav.tsx:100-127`).
- **Commands:** static `STATIC_KEYBINDING_COMMANDS` plus script pattern (`contracts/src/keybindings.ts:64`, `:140-143`); handlers register at runtime through `registerCommands` (`apps/web/src/shortcuts/dispatcher.ts:159`).
- **Panel/section contribution API:** not found (searched `register(Command|Panel|Surface|SettingsSection)|CommandRegistry|PanelRegistry|contributionPoint`).
- **Feature flags:** per-setting booleans, not a general system. Labs gates Workflows (`LabsSettingsPanel.tsx:308-330`, `useWorkflowEnvironmentIds.ts:20`, `WorkflowRuntime.ts:1062`, `:1091`). No flag service found (searched `featureFlag|FEATURE_FLAG|isFeatureEnabled|useFeature`).
- **Cross-feature imports are common:** `chat/AddSecretDialog.tsx:32` → settings; `settings/AcpRegistrySearchStep.tsx:34` → chat; `issue/IssueCommentComposer.tsx:27` → pullRequest. By import-line count: settings→chat 29, issue→pullRequest 31, chat→pullRequest 23.

### F. Client state

**Zustand (web only).** `zustand` appears in no mobile or package code (grep hits there are German translation text). Paths are under `apps/web/src/`.

*Persisted with `persist` middleware:*
- `composerDraftStore.ts:3044`: composer drafts (key `:140`)
- `rightPanelStore.ts:1026`: panel tabs
- `diffPanelStore.ts:115`: diff panel (its session store at `:281` is not persisted)
- `terminalUiStateStore.ts:613`: terminal UI
- `closedViewStore.ts:132`: closed views
- `browserFaviconStore.ts:121`: favicons
- `worktreeRepositoryChoiceStore.ts:25`: worktree repo choices
- `components/pullRequest/pullRequestReviewStore.ts:165`: review drafts

*Persisted by hand:*
- `browserHistoryStore.ts:177-351` (IndexedDB/localStorage)
- `promptStashStore.ts:89-98`
- `searchQueryHistoryStore.ts:9-35`
- `uiStateStore.ts:175-217,433` (project/thread/endpoint UI state)

*In memory* (no persistence seen):
- `browser/browserPointerStore.ts:10`, `browserSurfaceStore.ts:78`: browser pointer and webview layers
- `commandPaletteStore.ts:18`: palette open state
- `threadSelectionStore.ts:32`: multi-select
- `threadRepositoryPinsStore.ts:20`: repo pins for the session (`:14`)
- `threadPopoutStore.ts:33`: popout windows
- `previewMiniPlayerStore.ts:82`, `components/preview/threadPreviewMiniPlayerState.ts:35,42`: mini player
- `sidebarPendingFileDropStore.ts:29`: pending file drop
- `lib/attachmentUploadQueue.ts:50`: uploads
- `lib/addProjectToMachine.ts:111`: file copies
- `questionAttachments.ts:40,43,217`: pending answers
- `components/settings/themeEditorStore.ts:29`: theme editor
- `components/chat/canvasStore.ts:103`, `threadFindStore.ts:55`, `pendingKeys.ts:8`, `preparingComposerImages.ts:33,164`
- `components/pullRequest/guide/guideRunStore.ts:45`: guide runs
- `components/{AddProjectToMachineDialog.tsx:71,ThreadGroupDialog.tsx:50,customSnoozeDialogStore.ts:6,CommandPaletteResults.tsx:36}`, `components/sidebar/SidebarSearchResults.tsx:18`, `hooks/showThreadUndoNotice.ts:36`, `state/projectClones.ts:46`: dialog and transient state

**Atoms** (Effect `Atom` with `@effect/atom-react`):
- Server queries, subscriptions and commands. Factories in `packages/client-runtime/src/state/runtime.ts:805,990,1092-1192`; app wiring in `apps/{web,mobile}/src/state/*` (`web/state/shell.ts:27-28`).
- Some local state: preview sessions (`previewStateStore.ts:61-98`, atoms despite the name); mobile preferences and drafts (`apps/mobile/src/state/preferences.ts:41-51`, `use-composer-drafts.ts:104-152`).
- Bridge: the composer draft Zustand store is mirrored into an atom (`composerDraftStore.ts:4967-4970`).

**React Query or SWR:** not found. Thread subscriptions have a short-lived cache with a replay cursor (`09_connection-runtime.md:77-80`).

**Where WebSocket state lands:** `client-runtime` holds it in Effect `SubscriptionRef`s (`environmentShells.ts:289`, `:1359-1374`), exposed as atom families (`state/shell.ts:136-147`, `state/threads.ts:13-19`). Both apps build them from one `connectionAtomRuntime` (`web/state/threads.ts:52-54`, `mobile/state/threads.ts:43-44`), with one registry each (`web/rpc/atomRegistry.ts:6-9`, `mobile/state/atom-registry.ts:10`). I did not trace whether any Zustand store also keeps server data, beyond `guideRunStore.ts:16-19`, which registers from a server answer while an atom holds that answer.

**Mobile sharing:** mobile uses atoms only (`apps/mobile/package.json:56`). `apps/mobile/src` imports 228 distinct `client-runtime` subpaths (web: 247), most often `state/runtime`, `errors`, `state/shell`. `mobile-nitro` also uses atom-react (`package.json:19`). "Non-rendering logic … lives in `packages/client-runtime`" (`18_client-parity.md:27-31`).

**Why both exist / migration:** not found. Searched `git log --grep=zustand|atom` (one commit, no match), docs, `AGENTS.md`, and comments mentioning zustand (only `pullRequestReviewStore.ts:123`, `questionAttachments.ts:144`, neither explains it).

### G. Agent-driven UI

T3 exposes its own MCP tools to agents, injected per thread (`03_providers.md`, "T3 MCP tools").

**Custom UI in chat:**
- `html_preview` / `html_render` show a finished HTML page inline (`apps/server/src/mcp/toolkits/html/tools.ts:33-34`, `:82-96`), sandboxed away from the session (`docs/user/html-renders.md:9`).
- **MCP Apps** from third-party MCP servers render interactive UI below tool calls, with approval for non-read-only actions (`html-renders.md:17-23`), in an iframe with `sandbox="allow-scripts allow-forms"` (`apps/web/src/components/chat/McpAppFrame.tsx:551-557`); mobile uses a WebView (`apps/mobile/src/features/threads/McpAppWebView.tsx`, file listed only).

**Control of the app:**
- `t3_theme_set` restyles the app and sidebar row layout (`toolkits/theme/tools.ts:55-69`).
- `t3_widget_set` creates phone home-screen widgets (`toolkits/homeWidgets/tools.ts:21-32`).
- `send_to_user` posts Markdown (`toolkits/message/tools.ts:13-22`).
- `preview_*` drives the in-app browser, including `preview_evaluate` (`toolkits/preview/tools.ts:62-229`); plus thread organize/group/configure tools (`toolkits/thread/tools.ts:47-201`).
- A general tool to open panels or mount custom React components: not found (grepped `apps/server/src/mcp` for panel/layout/open/show tool names; not every toolkit was read).

### Residual risks
- Depth-1 history, so commit rationale is unavailable.
- Comparison counts are regex-based.
- "In memory" stores were classified by grep for persistence calls, not full reads.
- `AGENTS.md` is cited by section name; it was read in full.

## Part 2. Orca, read

## Code Context: Orca (`references/orca`, commit bcf5e20a)

Paths are relative to the clone. Nothing was built or run.

### A. Units of code

- `src/main`: Electron main, the runtime, `orcad` (headless runtime), daemon, agent integrations (`docs/ARCHITECTURE.md:53-63`)
- `src/renderer`: React UI and store, reused as the web client (`docs/ARCHITECTURE.md:61`)
- `src/preload`: typed `window.api` bridge, "No product logic" (`docs/ARCHITECTURE.md:60`)
- `src/cli`: the `orca` CLI (`docs/ARCHITECTURE.md:62`)
- `src/shared`: "Types and pure logic used by more than one process" (`docs/ARCHITECTURE.md:88`)
- `src/packages/process-host`: subprocess package `@orca/process-host` (`docs/ARCHITECTURE.md:70`)
- `src/wsl-guest`: small Node programs run inside WSL (`docs/ARCHITECTURE.md:65`)
- `mobile/`: React Native app (`docs/ARCHITECTURE.md:63`)
- `native/`: Rust PTY host and helpers (`docs/ARCHITECTURE.md:66`)
- `cloud/`: relay and push services, its own pnpm workspace (`docs/ARCHITECTURE.md:64`)

The root is a pnpm workspace whose only members are four `native/windows-*` addons and `src/packages/*`. Mobile is excluded on purpose (`pnpm-workspace.yaml:1-9`). The app itself is one package, with a `#shared/*` import alias (`package.json:12-14`).

The documented units are processes and folders, plus a few registries: RPC methods, CLI handler groups and build entry points (`docs/ARCHITECTURE.md:76-92`). The stated central idea is that the runtime owns projects, workspaces, terminals and agents behind one RPC protocol, and every UI is a client (`docs/ARCHITECTURE.md:5`). `AGENTS.md` only points to that document for structure.

### B. Enforcement

**oxlint `no-restricted-imports`** (`.oxlintrc.json`), Electron bans:
- `src/main/backend/**` (`:110-118`, `:292-326`): "Backend services use the typed desktop capability bridge; only the shell imports Electron."
- `src/main/runtime/**` (`:400-434`): "The runtime reaches windows, renderers and dialogs through RuntimeDesktopSurface; only the desktop shell imports Electron."

Other restrictions:
- Window/browser/updater/menu/tray code may not import the persistence `Store` (`:346-380`).
- `dispatcher.ts` and two plugin runtime files may not import `rpc-method-registry` (`:565-603`, `:623-660`).
- Some restrictions are about bundle weight or one canonical reader (agent lists, `@linear/sdk`, `ssh2`).
- File size is capped: 300 lines for `.ts`, 400 for `.tsx` (`:532-541`).

**CI import-graph check for Electron** (`config/scripts/static-analysis/process-boundaries/check-runtime-electron-ratchet.mjs`):
- `:2-3`: "Plain-Node runtime/CLI and all structured-chat lanes must remain Electron-free, including lanes not yet reachable. // esbuild reachability catches cross-file edges lint cannot; any electron importer fails (baseline is zero)."
- It bundles from `orca-runtime.ts`, `runtime-rpc.ts`, `orcad/main.ts` and `cli/index.ts` (`:15-23`), plus whole directories such as `backend`, `claude`, `codex`, `acp` and `src/shared` (`:25-40`). It fails on any `electron` import.
- The failure text says to "Put the Electron facility behind a port in src/main/host/" (`:155-159`).
- It is in the lint step list (`config/scripts/preflight/changed-checks/run-lint.mjs:34`). CI also boots `orcad`, because "graph purity alone does not prove runtime operation" (`.github/workflows/pr.yml:684`).

**Other import checks** (`check-import-boundaries.mjs`, run at `pr.yml:312`):
- `@orca/process-host` may only be imported through its public exports (`check-process-host-imports.mjs:79-87`).
- Legacy "compat" folders have allow-listed entry files and importers (`check-compat-boundary-imports.mjs:8-30`).

There are also many filename-discovered "ratchet" scripts (`pr.yml:642-646`) and ast-grep rules (`config/sgconfig.yml`, `config/ast-grep/rules/`).

**Not found:**
- A lint rule forbidding renderer→main, main→renderer, or imports between feature folders. I searched `.oxlintrc.json`, `config/oxlint*.json`, `mobile/.oxlintrc.json` and `config/ast-grep/rules`. A grep for relative renderer→`main/` and main/shared→renderer imports in non-test files found none.
- dependency-cruiser (no file of that name).
- TS project references exist only as node/web (`tsconfig.json:3-6`). The web config includes a few `src/main` files (`config/tsconfig.web.json:9-10`).
- knip exists as `audit:dead-code` (`package.json:29`); I saw no workflow that runs it.

### C. Plugins

**Yes. There is a full plugin system, on by default** (`src/shared/settings/default-global-settings.ts:226`; master switch `src/shared/plugins/plugin-system-settings.ts:3-5`).

- **Install without restart:** from a catalog, Git URL, local folder or development folder (`docs/site/content/docs/plugins/overview.mdx:28-49`). The install IPC handler calls `pluginService.refresh()` (`src/main/ipc/plugins/plugin-management-ipc.ts:92-120`). Dev folders reload on change (`docs/reference/plugin-isolated-frames.md:68-71`).
- **Manifest:** `orca-plugin.json` (`docs/reference/plugin-manifest.md`, generated from `src/shared/plugins`). It has `engines.orca`, `contributes`, `capabilities`, and an `execution` tier: `data` < `declarative` < `sandboxed-ui` < `trusted-worker` (`:16`).
- **Contribution points** (`:33-54`): panels, commands, events, hooks, keybindings, themes, fonts, syntaxes, custom editors, new files, settings, status bar items, language packs, VM recipes, MCP servers. `agentHarnesses`, `skills`, `taskSources`, `connections` and `sidebarCards` are reserved and empty. These are planned as "declared data that Orca renders and enforces, never arbitrary plugin UI" (`:279`).
- **Worker code:** a forked separate Node process (`src/main/plugins/workers/parent-process/plugin-host-process.ts:50-65`) that dynamically `import()`s the entry and calls its default `activate(orca)` (`workers/child-runtime/plugin-host-runtime.ts:105-133`). It is not OS-sandboxed: "A worker runs Node.js code with full access to your computer" (`overview.mdx:60`).
- **UI code:**
  - Desktop: an Electron `<webview>` with a partition per plugin, a custom protocol, CSP and no network (`plugin-isolated-frames.md:14-50`).
  - Browser clients: a `sandbox="allow-scripts"` srcdoc iframe (`src/renderer/src/components/plugins/frames/plugin-frame-element.tsx:142-145`).
  - "components" panels: a hidden module returns a tree that Orca draws (manifest `PanelContribution.ui`).
- **API:** `orca.host.call` / `window.orca.host.call`. Each method lists its allowed surfaces and required capability; params are strict and mutations audited (`docs/reference/plugin-host-api.md:5-70`).
- **Permissions:** user consent stored as a fingerprint; an update that crosses a trust boundary re-prompts (`plugin-system-settings.ts:14-18`). There are also a kill list and team policy files (`src/main/plugins/catalog/`).

### D. Agent adapters

There are two separate layers.

**Structured chat (no terminal)**
- The interface is `StructuredAgentSessionAdapter` (`src/main/native-chat/agent-session-wire/providers/structured-agent-session-adapter.ts:176-`). Core members are `open`, `acquire`, `dispatch` and `supportsLocation?`; many others are optional (rewind, compact, steering, MCP).
- Registration is a static array, `STRUCTURED_AGENT_RUNTIME_CATALOG`: `pi`, `codex`, `claude`, then `...ACP_LAUNCH_SPECS` (`src/main/runtime/agent-session/installation/structured-agent-runtime-metadata.ts:194-238`).
- Factories are chosen by `switch (entry.kind)` in `structured-agent-runtime-registrations.ts:284-304`. The types are in `structured-agent-runtime-registration-types.ts:129-162`.
- An ACP agent is an `AcpLaunchSpec` (`src/main/acp/launch/acp-launch-contract.ts:134-`) listed in `acp-launch-registry.ts:211-`. ACP agents share one `AcpStructuredSessionAdapter`, with per-agent dialects in `src/main/acp/acp-dialects/`. That factory still special-cases `cursor` and `opencode` (`structured-agent-runtime-registrations.ts:217,235`).
- Agent ids are open strings checked against the host registry (`src/shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle.ts:20-30`).

**Terminal CLI agents**
- A closed `TuiAgent` string union (`src/shared/agent-launch/catalog/tui-agent.ts:1-51`), with `TUI_AGENT_CONFIG: Record<TuiAgent, …>` (`tui-agent-config.ts:357`), display names and other side tables.
- There is no single adapter folder or interface.

**Cost of one agent**
- Non-test files that mention the name as a word (`git grep -lwi`):

| Agent | main | shared | renderer | cli | preload | mobile/src |
|---|---|---|---|---|---|---|
| `jcode` (terminal/hooks agent) | 23 | 45 | 10 | 2 | 0 | 2 |
| `zcode` | 73 | 54 | 42 | 3 | 5 | 3 |

  Only some of these sit in paths named after the agent (jcode: 5 main, 8 shared).
- Non-test files containing `Record<TuiAgent,` (including `Partial`): main 7, shared 36, renderer 9, preload 1, mobile 3.
- Lines comparing an `agent`/`provider`/`harness`-named value with `claude|codex|pi|antigravity|opencode|gemini|grok`: main 744 lines in 397 files, shared 269/138, renderer 254/134, mobile 51/23. This is a regex estimate; it misses `switch`/`case` and may include false positives.
- A written "how to add an agent" guide: not found (grep over `*.md` and `src` for "add(ing) a new agent/harness").

### E. Built-in features in the renderer

- **Layout:** feature folders under `src/renderer/src/components/` (about 100 directories: editor, terminal-pane, browser-pane, right-sidebar, settings, task-page and others).
- **Registries are typed unions plus hand-wired switches:**
  - Top-level pages: the `TopLevelView` union (`src/shared/ui-chrome/ui-chrome-types.ts:132-142`), rendered by an `activeView === …` chain (`app-shell/AppWorkspaceShell.tsx:120-130`).
  - Tab types: the `TabContentType` union (`src/shared/workspace-layout/tab-groups/tab-types.ts:18-30`).
  - Right sidebar: `STATIC_RIGHT_SIDEBAR_TABS` plus `` `plugin:${string}` `` (`ui-chrome-types.ts:98-117`), with lazy loaders in `right-sidebar/right-sidebar-panel-loaders.ts:4-17`.
  - Commands: `KEYBINDING_DEFINITIONS` (`src/shared/keybindings/definitions.ts:41`) and one registered dispatcher (`lib/app-commands/app-command-dispatch.ts:16`).
  - Settings: section groups with fixed ids (`components/settings/page/settings-lazy-section-groups.tsx:13-22`).
- **Flags:**
  - "Release flag": a hardcoded constant, `const PROVIDER_SWITCH_RELEASED = true`, with the comment "Off hides every switch surface and the host refuses switches" (`src/shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release.ts:1-6`). It was the only `_RELEASED = true|false` constant my grep found.
  - "Dark build switches": build-time defines, currently only `ORCA_SIDEBAR_INPUTS` (`config/dark-build-switches.cjs:4-7`). Release packaging refuses them (`:58-66`).
  - Per-feature user settings plus cloud-team policy, e.g. `selectBotsEnabled` (`lib/bots-enabled.ts:9-17`) and `experimentalActivityCenter` (`lib/activity-center-enabled.ts:7-19`).
  - A general enable/disable mechanism per feature: not found.
- **Imports between features are free.** A script counting non-test imports found 636 directed folder-to-folder edges (excluding `ui/`), 121 pairs importing in both directions. Example: editor↔right-sidebar (`editor/check-details/panel/CheckRunDetailsPanel.tsx:7` and `right-sidebar/source-control/commit/use-entry-mutations.ts:10`).

### F. Client state

**Main store**
- One `useAppStore` composed from 53 slices (`src/renderer/src/store/index.ts:110-181`); `AppState` is their intersection (`store/types.ts:57-`).
- It uses a custom `createChunkedStore` with key-scoped subscriptions (`store/create-chunked-store.ts:1-30`), wrapped in several middlewares.
- `store/` holds about 986 non-test, non-fixture files and 126k lines.

**Slices** (folders under `store/slices/` unless noted)
- Workspaces: repos (`store/repos`), worktrees, terminals (`store/terminals`), tabs, editor, browser
- UI and config: ui, settings, keybindings
- Agents: agent-status, agent-inventory, teammate-view, workspace-attention
- Integrations: GitHub (`store/github`), hosted-review, linear, jira, diff-comments, task-creation, feedback
- Hosts and system: ssh, wsl, ephemeral-vm, runtime-status, runtime-host-updates, preflight, process-stats, usage, workspace-cleanup, dictation, orca-profiles

**Smaller standalone stores**
- About 40 files, under `store/plugins/*`, `store/appearance`, `components/wsl-move`, `components/editor/*`, plus git, terminal-restore and i18n stores.

**Persistence and separation**
- No `zustand/middleware` (so no `persist`): grep found none. UI fields are written to main via `window.api.ui.set` (`app-shell/storage/use-persisted-ui-writer.ts:242`, `store/repos/repo-ordering.ts:75`).
- Components read through `useAppStoreKey/Entry/Fields` and write through `appStoreActions` (`store/AGENTS.md:5-21`). Side observers are listed in `store-observer-installers.ts:15-20`.
- No React Query or other cache library in the desktop app (grep of root `package.json`).

**Host state**
- IPC subscriptions are installed once by `useIpcEvents` (`hooks/useIpcEvents.ts:26`) → `installAppLifetimeIpcEvents` (`hooks/ipc-events/app-lifetime-ipc-bridge.ts:98-145`), with per-domain bridges that feed the store.
- RPC calls go through `callRuntimeRpc` (`docs/ARCHITECTURE.md:87`), with sync code under `src/renderer/src/runtime/`.

**Mobile**
- Uses TanStack React Query with persistence (`mobile/package.json:31-32`, `mobile/src/query/host-query-persistence.ts:135-160`) and its own modules; no zustand.
- Metro watches only `../src/shared` (`mobile/metro.config.js:6,43`). Mobile shares types and pure logic (heaviest: `native-chat`, `bots`, `agent-session`, `remote-runtime`), including `sidebar-list` and `workspace-layout`, but no store.
- There is one non-test type import from `src/main` (`mobile/src/notifications/mobile-notifications.ts:20`).

**Ownership moving to the host**
- **A design doc about this: not found.** I searched tracked `*.md` outside the docs site and grepped `*.md`, `src/shared` and `src/main/runtime` for window-owned/main-owned/renderer-owned/"layout owner" wording.
- Code comments show it:
  - Layout is already main-owned: "Main owns layout: a window save's layout fields are dropped, and its view record is written into main's own records. Paired-server partitions pass through." (`src/main/persistence/window-save-view.ts:1-3`).
  - `mainOwnsTabLayout` is true for every non-paired-server host (`src/main/runtime/terminal/launch/main-owned-tab-layout.ts:5-9`). Some comments still describe "window-owned" hosts (`runtime/session-tabs/layout/headless-pane-move-to-new-tab.ts:24`).
  - Sidebar inputs are moving next, "off in shipped builds" (`src/shared/sidebar-list/feed/sidebar-inputs-switch.ts:1-10`).
- Store performance is guarded by ratchets on wildcard subscriptions (`store/AGENTS.md:26`) and memory/OOM probes (`store/index.ts:256-264`).

### G. Agent-driven UI

- **CLI (the main control path).** `orca worktree activate`, `terminal create|split`, `file open`, `browser click|fill|screenshot`, `plugin open|shot` (`src/cli/specs/core.ts:69,190,242`; `file.ts:9`; `browser-basic.ts:17-61`; `plugin-view.ts:7,26`). Agents learn it from the `orca-cli` skill (`skills/orca-cli/SKILL.md`).
- **Inline visuals.** Agents are told "Orca can show a chart, diagram, table, report or mockup inline in this chat as an HTML page" and save HTML to a per-chat scratch folder (`src/main/native-chat/conversation-files/native-chat-visuals-delivery.ts:93-121`). It renders in a `sandbox="allow-scripts"` iframe (`components/native-chat/media/visuals/NativeChatVisualFrame.tsx:203-210`).
- **MCP Apps (SEP-1865).** `ui://` HTML resources from any MCP server's tools render in chat (`src/shared/native-chat/mcp-apps/native-chat-mcp-app.ts:3-6`) in a sandboxed iframe (`components/native-chat/mcp-apps/NativeChatMcpAppFrame.tsx:57,413`). The document and result are saved with the chat (`src/main/native-chat/mcp-apps/mcp-app-snapshot.ts:1`).
- **Plugins.** An agent can build a panel and screenshot it with `orca plugin shot` (`plugin-view.ts:26-27`; skill `skills/orca-plugin-authoring`).
- **An Orca-owned MCP server exposing UI-control tools:** not found (grep for `McpServer(`, `server.tool(`, `registerTool(` in `src/main` and `src/cli`; `cloud/` not searched).
- There is also an optional Claude artifact tool setting, off by default (`src/shared/settings/default-native-chat-settings.ts:13`).

### Start Here

`docs/ARCHITECTURE.md`, then `config/scripts/static-analysis/process-boundaries/check-runtime-electron-ratchet.mjs` (the boundary mechanism) and `docs/reference/plugin-manifest.md` (the extension model).

### Residual risks

- The counts (agent switches, cross-feature edges, standalone stores, store lines) are grep or script estimates.
- A few citations rest on grep hits or approximate line ranges, not a full read of the file.
- The clone is shallow (one commit), so the direction of the state migration cannot be checked against history.
- The plugin docs were read in part; host API behaviour was not checked against the implementation.

## Part 3. Orca's plugins, observed

## Orca plugin system probe (running app)

Started 2026-12-24 16:10 CET. Machine: Daniel's Mac (Mac16,12, 24 GB), macOS, Orca UI language German.

### Versions and starting state
- Installed app: /Applications/Orca.app 1.4.299 (Electron 45.6.1).
- Source in references/orca: package.json says 1.4.214, HEAD bcf5e20a (2026-12-24 01:58 -0800). Its docs name releases up to 1.4.291, so package.json does not reflect the source's age.
- The Orca GUI was not running at start (only the terminal daemon, 16 days old); the probe launched it.
- Plugin system was already on (pluginSystemEnabled=true, set by Orca's default); two bundled theme plugins installed; no development folders. `00-baseline.txt`
- Method: GUI driven with cua-driver in the background, Orca window moved to a temporary virtual display; the rest via `/Applications/Orca.app/Contents/Resources/bin/orca plugin …`.

### 1. Install without restart
Did: copied hello-tsx and hello-worker-panel to the scratch folder; `orca plugin install <folder>`, first without then with `--approve`. (GUI "Add plugin → From a folder…" not used: cua-driver refuses to open that drop-down in the background.)
- Without approval: exit 3, "Nothing was installed". `01-cli-approval-required.txt`
  - hello-tsx grants: "Shows its own code in sandboxed panels or editors inside Orca; an editor reads every file it opens."
  - hello-worker-panel grants: "Runs its own code in a separate Node.js process on the Orca host, with your user account’s access to that machine." + "Store data in the plugin's own storage folder" + "Read and change the plugin's own settings" + "Get notified when agent status changes".
  - Both also: source folder, "Publisher: local", "Make sure you trust this folder: Orca has not checked it…", a fingerprint bound to files and access.
- With approval: both installed, listed and drawn in the right sidebar with no restart (same Orca pid 13269 throughout).
- Time: install command 0.25-0.3 s; command start to panel drawn and captured 0.7 s (tsx: 1.1 s for a separate open+shot after leaving Settings) / 1.3 s (worker panel).
- Worked: ticking a task in hello-tsx changed it to Done; hello-worker-panel's worker filled "New task" from its settings ("Write a test"). `01-install-hello-tsx.txt`, `01-install-hello-worker-panel.txt`, `01-hello-tsx-in-sidebar.png`, `01-worker-panel-in-sidebar.png`, `01-settings-after-install-tsx.png`
- The GUI approval dialog for the worker plugin: see the end of section 2.
- GUI approval screen for a sandboxed panel (development copy): "Fügt ein Panel hinzu" / "Führt den Code des Herausgebers in Orca aus, um dessen Ansicht zu rendern. Orca zeigt, worauf er zugreifen kann, und fragt vor dem Aktivieren nach." / "Updates fragen nur bei neuem Zugriff erneut" / "Kein weiterer Zugriff", buttons "Ausgeschaltet lassen" / "Plugin aktivieren". `01-gui-approval-dialog-sandboxed.png`
- GUI switch re-enabling a disabled worker plugin showed NO dialog and enabled at once, both after a GUI disable and after a CLI disable. CLI `plugin enable` on the same state demands `--approve` again (exit 3). `07-cli-disable-enable.txt`, `01-gui-enable-after-cli-disable.png`

### 2. Where the code runs
`02-ps-worker-running.txt`, `02-ps-worker-panel-open.txt`, `02-ps-tsx-panel-open.txt`
- Worker: its own process `Orca Helper …/app.asar.unpacked/out/main/plugin-host-entry.js`, direct child of the Orca main process, run with ELECTRON_RUN_AS_NODE (Electron's binary as Node), ~113 MB RSS, no child processes. Stdio are unix sockets plus a Node IPC channel. Environment variable names: ELECTRON_RUN_AS_NODE PATH HOME USER LOGNAME LANG TMPDIR SSH_AUTH_SOCK ORCA_USER_DATA_PATH GIT_TERMINAL_PROMPT NODE_CHANNEL_FD NODE_CHANNEL_SERIALIZATION_MODE.
- Panel: each open plugin panel has its own extra renderer process (`Orca Helper (Renderer)`, started with dnsPrefetchingEnabled=false), ~87-93 MB RSS. It appeared when the panel opened and was gone when another panel was shown.
- The worker stayed running after its panel was closed (seconds-to-minutes observed).
- Per worker plugin: with two worker plugins active there were two separate plugin-host-entry.js processes (~107 and ~113 MB), each a child of the main process. `02-ps-two-workers.txt`

GUI approval screen (first approval of a development copy of the worker plugin): Settings → Plugins lists it as "Muss geprüft werden" with a "Prüfen" button. The page shows "Vollzugriff" (full access), "Dev · nicht verifiziert", buttons "Ausgeschaltet lassen" / "Plugin aktivieren", what it adds (a sidebar panel), and under "KANN ZUGREIFEN AUF": "Full access, like any app you install. Runs its own code. It can read your files, use your saved logins, SSH keys and the network, run other programs, and control Orca, including your terminals and agents. Updates can change its code.", chips "Agents", "Its own data", expandable "All 3 permissions" (own data folder; own settings; agent status notifications). `01-gui-approval-dialog-worker.png`, `01-gui-approval-permissions.png`, CLI text `04-dev-load-broken-worker-unapproved.txt`

### 3. A worker that dies (`kill -9`)
`03-kill-worker.txt`
- Orca stayed up and reachable. The panel stayed on screen with its content; no message, toast or badge was visible after the first kill. `03-after-kill.png`
- Worker restarted by itself: backoff 500 ms, 2 s, 5 s (log: "worker exited unexpectedly (code null); restart N in …"). New pid seen within 1 s after the first kill. "Suggest" in the still-open panel worked against the new worker. `03-suggest-after-restart.png`
- 4th kill within ~70 s: no restart; status `errored`, log "marked errored after repeated failures". The plugin's panel and its sidebar tab disappeared (sidebar fell back to the file explorer), without any pop-up. `03-errored-panel.png`
- Settings → Plugins then shows "Gestoppt" (stopped), "3-mal in Folge abgestürzt" (crashed 3 times in a row) and a "Neu starten" (restart) button. `03-settings-errored.png`
- "Neu starten" → status idle; reopening the panel started a new worker and the panel showed its stored tasks. `03-recovered-panel.png`

### 4. A broken worker
Development copy "broken-worker"; each variant written over worker/main.mjs (Orca reloads on save).
All three: 3 restarts (500 ms, 2 s, 5 s), then `errored`; Settings shows "Gestoppt", "3-mal in Folge abgestürzt" / "Nach einem Fehler gestoppt … Starte es neu", "Neu starten"; its panel is withheld ("Orca shows none of its panels or editors"). The Orca window stayed usable: after each variant, CLI round trip ~0.2 s and another plugin's panel opened and drew in ~0.8 s (one exception during a reload-started loop, below). The other worker plugin's process was unaffected.
- a) Syntax error: errored after ~8 s. Detail page's log box and `plugin logs` show "SyntaxError: Unexpected identifier 'is'" with a Node-internal stack (no plugin file/line). `04a-syntax-error.txt`, `04a-settings-syntax-error.png`, `04a-detail-syntax-error.png`
- b) `throw` in activate: errored after ~8 s; error shown with file:line:column (main.mjs:2:9). Saving the file cleared the previous errored state and tried again. `04b-throw-in-activate.txt`
- c) `while(true){}` in activate: each attempt is cut after 10 s ("worker did not become ready within 10000ms"), 4 attempts, errored after ~48 s. Each attempt's process ran at ~100% of one core (~113 MB) and was killed. GUI snapshots, leaving Settings, clicking another plugin's panel and `orca status` (0.19-0.22 s) all kept working during the loop. `04c-endless-loop.txt`, `04c-workspace-during-loop.png`
- Disabling while it loops depends on how the worker was started:
  - Started by a panel/`dev request`: the GUI switch disabled it and the process was gone within 3 s; the pending request answered "plugin worker activation was cancelled" (3.5 s).
  - Started by Orca itself reloading the development folder after a save (the plugin had been errored): the GUI switch greyed out and stayed so, the process kept looping and restarting, and the disable only took effect when all attempts had failed (~45 s). `orca plugin disable` returned after 44.9 s; `orca plugin list` issued during such a reload returned after 44.9 s. `04c-settings-during-reload-loop.png`

### 5. A broken panel
Development copy "tsx-dev" (a "components" TSX panel: the plugin code runs in its own guest renderer and Orca draws the controls) and "html-probe" (an HTML panel, a visible webview).
- Throw during render, panel open when saved: red banner in the panel "TSX Dev konnte nicht geladen werden. Die zuletzt geladene Version wird angezeigt." with `src/panel.tsx:31:9: …`; the last good UI stays below. `05a-panel-throw-while-open.png`
- Same code, panel opened fresh: only the banner ("could not be loaded"), no UI. `05a-panel-throw-fresh-open.png`. Both times the error is in `plugin logs`; plugin status stays `idle`. `05a-panel-throw.txt`
- Endless loop in render: guest renderer at ~100% of one core; panel shows "Wird geladen…"/blank; after ~10-16 s Orca kills the renderer, the panel says "Dieses Plugin-Panel reagiert nicht mehr und wurde angehalten." and its sidebar tab reads "TSX Dev — Fehler" with a red dot. Re-clicking the tab starts a new guest, which spins and is killed again. Plugin status stays `idle`. (In the screenshots the centred message is hidden behind Daniel's floating editor; it is in the accessibility tree.) `05b-panel-loop.txt`, `05b-panel-loop-after.png`
- Endless loop in a button handler: same kill after ~10 s while the panel stays visible; switching to another panel killed the looping renderer at once. `orca plugin disable` while it looped removed renderer and tab within 1 s. `05b-panel-loop.txt`
- The rest of the window stayed responsive: accessibility snapshot 0.26 s, click to another panel worked, CLI ~0.2 s.
- HTML panel: a throw in a click handler only logs ("panel.html:494 Uncaught Error: …"); nothing visible, panel keeps working. A `while(true){}` click: 100% CPU, killed after ~12 s with the same "stopped responding" message and "— Fehler" tab; snapshot 0.24 s and CLI 0.20 s during the loop. `05c-html-panel.txt`

### 6. Reload on change
`06-reload.txt`, `06-before-edit.png`, `06-after-edit.png`
- Editing panel text in the development folder updated the open panel without restart in 0.74 s and 0.60 s (write to text visible in the accessibility tree).
- A ticked task stayed ticked across reloads (atom state kept). The guest renderer process is replaced on each reload.
- Saving the worker's main.mjs restarts the worker (section 4).

### 7. Disable and uninstall
`07-disable-worker.txt`, `07-uninstall.txt`, `07-settings-after-disable.png`, `07-after-disable-tsx.png`
- Disable: the panel's sidebar tab disappears without restart (sidebar falls back to the file explorer), the worker process and guest renderer are gone within 2 s. Stored data is kept. Approval stays in settings; the key is added to `disabledPlugins`.
- Uninstall of an installed plugin with its panel open: tab and panel gone at once, worker process gone, `plugins/<key>` and `plugins-data/<key>` (storage.json / panel-state.json) deleted, approval and disabled entry removed from settings. The Chromium partition folder `Partitions/orca-plugin-<hash>` stays on disk (contents not inspected).
- `dev unload` of a development folder: plugin disappears, but its `plugins-data/<key>` and its approval / disabled entries in settings stay. Installing and uninstalling the same key removed them.
- Uninstall was run with `orca plugin uninstall` (the GUI's "more actions" drop-down could not be opened in the background).

### 8. Reach beyond the wall (sandboxed panel, no capabilities declared)
Same probe in a components panel and in an HTML panel; identical results. `08-reach-components-panel.txt`, `08-reach-html-panel.txt`
| Attempt | Result |
| --- | --- |
| `process`, `require` | undefined; origin `orca-plugin-frame://<hash>` |
| `fetch('https://example.com')`, `fetch('http://127.0.0.1:9/')` | `TypeError: Failed to fetch` |
| `new WebSocket('wss://example.com')` | error event |
| `<img src="https://example.com/…">` (HTML panel) | blocked |
| log after 5 s | `blocked connect-src https://example.com: plugin frames have no network` (same for loopback, wss, img-src) |
| `storage.get`, `workspace.readContext`, `notifications.show` | `capability_denied: plugin does not have the "…" capability` (`host.has` returns true for these) |
| `terminal.sendText` | `not_permitted: method terminal.sendText is not available to plugin panels` (`has` false) |
| `shell.openExternal` without a click | `not_permitted: shell.openExternal needs a click or key press in the frame` |
| `no.suchMethod` | `unknown_method` |

### Docs claim vs observed
- CLI help/docs: re-enabling a disabled plugin that runs code needs approval again. Observed: true for `orca plugin enable`; the GUI switch re-enabled it with no dialog (after a GUI disable and after a CLI disable).
- `plugin shot` is documented to capture exactly the panel. Observed: overlays lying over the panel area (floating workspace, update toasts) are in the PNG. `01-hello-tsx-panel.png`
- plugin-isolated-frames.md says uninstall clears the plugin's partition. Observed: the partition folders remain on disk (~1.8 MB each); whether their contents were cleared was not checked.
- plugin-authoring.md: a components panel keeps its last good version when a save fails to load. Observed: only if the panel was open during the save; a fresh open shows just the error.
- Matched the docs: network closed to frames, capability errors, host-run panel isolation, hot reload keeping atoms, error on `plugin logs` for panels.
- Not stated in the docs read, observed: a disable (GUI or CLI) and `plugin list` block for ~45 s while Orca is reload-restarting a looping development worker.

### Not tested, and why
- GUI "Add plugin → From a folder… / From a Git URL…", "Development folders…" and GUI uninstall: drop-down menus; cua-driver will not open them without taking focus from Daniel's screen.
- Git/catalog install and updates: out of scope.
- A worker that loops or leaks *after* activation (inside a request or event handler), memory/CPU limits, idle worker stop, Orca main process crash: not part of the asked steps.
- DNS prefetch / WebRTC leaks (no packet capture); `openExternal` with a click, `files.saveAs`, clipboard, `window.open`, navigation away: would open things on Daniel's desktop or touch his clipboard.
- What a trusted worker can reach (files, network): not exercised.
- Typing in a terminal during the loops (Daniel's real terminal was left alone); responsiveness was measured by CLI round trip, accessibility snapshots and clicks, not frame rate.

### Cleanup and what is left behind
`09-final-state.txt`, `09-orca-audit.log`, `09-final-window.png`
- All probe plugins uninstalled / unloaded; no worker or guest processes; plugin settings identical to the baseline (only the two bundled themes; no dev folders; nothing disabled).
- Orca window moved back to its frame; temporary virtual display removed; right sidebar on the file explorer.
- Left: the Orca app is still running (it was not running before; the probe launched it).
- Left in `~/Library/Application Support/orca/`: `plugins-data/audit.log` (new; CLI approvals and the probe's storage writes), `plugins-data/plugin-install-stats.json` (catalog install counts, appeared during the probe), five `Partitions/orca-plugin-*` folders (~9 MB).
- Left: scratch copies in ~/Projekte/dm-bench-scratch/orca-plugin-probe/.
- Screenshots show Daniel's Orca window (home folder names, tab titles); this folder is gitignored and local only.

### Side observation
- `orca plugin` approvals given on the command line appear in `audit.log`; approvals and disables made in the GUI did not.

## Part 4. How Orca stores its built-in parts

Read from `references/orca` and from the names of files and tables in the data folder of the installed Orca 1.4.299 (`~/Library/Application Support/orca/`). No contents were read.

- **One shared database for most built-in parts.** `profiles/local-default/profile-state.db` has a table `profile_state_documents (domain TEXT PRIMARY KEY, payload, domain_version, revision, updated_at, content_hash)`. The installed app held 35 domains, among them `settings`, `ui`, `repos`, `projects`, `automations`, `sshTargets`, `worktreeMeta` and `workspaceSession`.
- **One shared object in the code.** A single `Store` type is the intersection of about 30 groups of operations, one per area (`src/main/persistence/loading-store/store-domain-composition.ts`). A save writes only the rows of the domains a change touched (`src/main/persistence/profile-save-domains.ts:3-4`).
- **Separate database files** beside it: `agent-session-domain.db` (the chat record: `agent_session_*` and `journal_*` tables), `orchestration.db` (bots and messages between agents), `agent-model-catalog.db`, `mobile-notification-dismissals.db`, and `profiles/local-default/orca-github-cache.db`.
- **One lint rule about access.** Window, browser, updater, menu, tray and hang-watchdog code may not import the `Store` (`.oxlintrc.json`, the `no-restricted-imports` pattern on `persistence/loading-store/store`). No rule was found that keeps one feature's code away from another feature's domain.
- **Plugins** each get `plugins-data/<key>` (observed in part 3).
- Not checked: whether any built-in part reads another part's domain in practice.

For comparison, T3 Code keeps one database with one numbered list of about 180 migrations for all features (`references/t3code/apps/server/src/persistence/Migrations`, file names read only).
