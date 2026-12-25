# Which recorded decisions on Modules, Plugins and Client state follow T3 Code, Orca, both or neither

Area: ADR 0010, ADR 0011, ADR 0012 and "What a module is and what keeps modules apart" (issue 9), points 1 to 25.

Paths in citations are relative to the app's clone (`references/t3code` or `references/orca`). Nothing was run. "Inferred" marks a conclusion of the report's writer.

## 1. Count

- both: 7
- T3 Code only: 7
- Orca only: 6
- mix: 0
- neither, solved differently: 19
- neither, not in the apps: 1
- no decision to compare: 4

Total entries: 44. Departures listed in part 2: 33.

Words used below: a **package** is a folder of code with its own name that states what other code may use. **State** is what a screen remembers. **Atoms** (from the Effect library) keep state in many small pieces; **Zustand** is a popular library that keeps it in a central "store". A **sandboxed frame** is a walled-off area of a window whose code cannot touch the rest. An **MCP server** is a small add-on program that gives a coding agent more tools.

## 2. The departures

Ordered by how much of DM Bench would be built differently if the decision changed to what the apps do, largest first. The order is inferred.

### D1. ADR 0010 and "What a module is", point 5: a Module never uses another Module; what two need moves down into a shared library (named departure, checked)

- **DM Bench:** no Module imports another, not even its public part. If two need the same thing, for example the code editor, it becomes a shared library.
- **T3 Code:** does not forbid it. In the web app, features import each other freely. By my count of import lines between folders under `apps/web/src/components/`: settings from chat 29, issue from pullRequest 31, chat from pullRequest 25; 19 pairs of folders import each other in both directions. `apps/web/src/components/chat/AddSecretDialog.tsx:33`: `import { SecretSourceSelect } from "../settings/SecretSourceInput";`. Among packages, too: `packages/source-control-bitbucket-data-center/src/shared/icon.ts:1`: `export { icon } from "@t3tools/source-control-bitbucket/shared/icon";`, and the Fx and Kiro drivers are built on the ACP provider package (`packages/provider-fx/package.json:16`: `"@t3tools/provider-acp": "workspace:*",`), which the notes treat as a shared base (`03_providers.md:19`).
- **Orca:** features import each other freely. My count under `src/renderer/src/components/` (tests and `ui/` left out): 641 one-way links between pairs of folders, 123 pairs in both directions. `src/renderer/src/components/editor/check-details/panel/CheckRunDetailsPanel.tsx:7`: "import { SourceControlFixSplitButton } from '@/components/right-sidebar/source-control/panel/source-control-fix-split-button'", while `right-sidebar/source-control/commit/use-entry-mutations.ts:8-11` imports from `components/editor/autosave/`.
- **Class:** neither, solved differently. Both do move shared code into shared places (T3 Code's `packages/shared` and `client-runtime`, Orca's `src/shared`), but as a habit, with direct feature-to-feature imports alongside.
- **What forced it:** a sentence of `VISION.md`, line 39: "so when we change things, deactivate things, add things, delete things, they won't be able to negatively affect other parts of the app". ADR 0010 rejected "declared dependencies" between Modules: "Switching one Module off would take those that depend on it with it."
- **Following the apps would be:** a feature may import another feature directly, and code moves into a shared folder or package when that is convenient (inferred).

### D2. "What a module is", point 4, and ADR 0010, for all other Modules: a feature imports only the Core's public entry points and shared libraries

- **DM Bench:** the same limit applies to screen and product features (session view, Kanban board, editors, Git).
- **T3 Code:** its import rules are about other things (no root import of two packages, server and screen code kept apart in code-host packages). `vite.config.ts:58`: "Import from an explicit @t3tools/client-runtime/* subpath. The package has no root export." Web features import anything in the web app: `apps/web/src/components/issue/IssueCommentComposer.tsx:27`: `import { readableFailure } from "../pullRequest/pullRequestDetail.logic";`.
- **Orca:** its import rules keep Electron out of the host code and a few heavy libraries lazy, nothing between features. `.oxlintrc.json:380`: "… asks the core for writes; the profile Store belongs to the core." is one of the few rules about who may reach a central part, and it covers window and menu code only.
- **Class:** neither, solved differently.
- **What forced it:** a sentence of `VISION.md`, line 39: "so when we change things, deactivate things, add things, delete things, they won't be able to negatively affect other parts of the app".
- **Following the apps would be:** features import whatever they need inside one app; lint rules are added only where a boundary has caused trouble (inferred).

### D3. ADR 0010 and "What a module is", point 1: DM Bench is a Core with Modules on top of it

- **DM Bench:** a Core holds what everything stands on (Projects, Sessions and their records, the Harness Contract, the connection, Pairing, the frame of the screen). Every other part DM Bench ships is a Module outside it.
- **T3 Code:** it has a small "core" only for some kinds of parts. Harness drivers and code-hosting integrations (GitHub and so on) are separate packages (a package is a folder of code with its own name that lists what others may use) built on `provider-core` and `source-control-core`. `docs/internals/03_providers.md:22-24`: "Providers live in `packages/provider-<name>` … Server code imports only `@t3tools/provider-core/server/*`, contracts, and shared". Sessions, the record and the screen's features live together inside the server and web apps; the web app's features import each other (`apps/web/src/components/chat/AddSecretDialog.tsx:32`: `import { SecretInput } from "../settings/SecretInput";`).
- **Orca:** one package for the whole app, split by process and folder. `docs/ARCHITECTURE.md:5`: "the **runtime** (`OrcaRuntimeService` …) owns projects, workspaces, terminals and agents on one machine, and answers one RPC protocol." (design note). That runtime is a central part, but features are not separate parts on top of it.
- **Class:** neither, solved differently. T3 Code does it for harnesses and code hosts only.
- **What forced it:** a sentence of `VISION.md`, line 39: "so when we change things, deactivate things, add things, delete things, they won't be able to negatively affect other parts of the app". ADR 0010 names this as the reason.
- **Following the apps would be:** one central server or runtime plus ordinary feature folders, with separate packages only where a boundary has earned one (inferred).

### D4. ADR 0012 and "What a module is", point 17: the device's own state is in atoms too, and there is no second state library (named departure, checked)

- **DM Bench:** unsent text, which Session is open and where it is scrolled, and the device's look are held in atoms like everything else. No Zustand.
- **T3 Code:** the web app (which its desktop app wraps) keeps its own state in Zustand. `apps/web/package.json:81`: `"zustand": "^5.0.11"`; `apps/web/src/composerDraftStore.ts:116`: `import { create } from "zustand";` (unsent text); 43 files in `apps/web/src` import it. The phone app has no Zustand: its second tool is React's own `useState` (see Corrections).
- **Orca:** Zustand for all of it on the desktop (`package.json:411`: `"zustand": "^5.1.0"`), and React Query (a library for fetched data) on the phone (`mobile/package.json:32`: `"@tanstack/react-query": "5.108.7",`), no Zustand there.
- **Class:** neither, solved differently (judgement: T3 Code's phone app alone does what DM Bench decided; neither desktop or web Client does).
- **What forced it:** an earlier decision: ADRs 0006 and 0009, as above. ADR 0012 adds against T3 Code's web arrangement: "It is two ways to hold state, T3 Code records no reason for having both".
- **Following the apps would be:** Zustand for the desktop interface's own state (inferred).

### D5. ADR 0012 and "What a module is", point 17: what the Host reports is held in Effect atoms

- **DM Bench:** data coming from the Host lives in "atoms" (small separate pieces of state, from the Effect library, that the screen subscribes to), not in a Zustand store (a popular library that keeps state in a central "store").
- **T3 Code:** yes. `packages/client-runtime/src/state/threads.ts:16`: "const family = Atom.family((key: string) => {"; web and phone both read these (`apps/web/package.json:30` and `apps/mobile/package.json:56` list `"@effect/atom-react"`).
- **Orca:** no. One Zustand store holds it. `src/renderer/src/store/index.ts:110`: "export const useAppStore = createChunkedStore<AppState>()(", built from 53 parts ("slices", lines 126-178).
- **Class:** T3 Code only.
- **What forced it:** an earlier decision: ADRs 0006 and 0009 (the Client's connection code is Effect and is reused by the Phone App). ADR 0012 gives that reason.
- **Following the apps would be:** the apps differ; what they share is one state library that the whole Client reads from (inferred).

### D6. "What a module is", point 5 (last sentence), and ADR 0010: while DM Bench runs, a Module reaches another only through the Core

- **DM Bench:** one part cannot call another directly at run time; the request goes through the Core.
- **T3 Code:** features call each other directly. The chat opens the diff panel by calling its state: `apps/web/src/components/chat/useRightPanelActions.ts:345-346`: `useDiffPanelStore.getState().selectToolCall(activeThreadRef, target);` `useRightPanelStore.getState().open(activeThreadRef, "diff");`.
- **Orca:** features call each other directly too: `use-native-chat-usage-reset-authority.ts:26` calls the status bar's `hasExhaustedUsageWindow`. One job has a narrower opener (`components/native-chat/files/use-native-chat-changed-file-open.ts:39`), but it is not a rule.
- **Class:** neither, solved differently.
- **What forced it:** a sentence of `VISION.md`, line 39: "so when we change things, deactivate things, add things, delete things, they won't be able to negatively affect other parts of the app". How a request such as "open this diff" travels through the Core is not decided (ticket 23, point 6, raises it).
- **Following the apps would be:** direct function calls between features (inferred).

### D7. "What a module is", point 1, and ADR 0011 (rejected option "no Plugins, only Modules"): a user can add Plugins to a running DM Bench

- **DM Bench:** besides the parts it ships, a user can add parts to a running DM Bench. Nothing for this is built in the first slice.
- **T3 Code:** has no plugin system and refuses one from contributors. `CONTRIBUTING.md:28`: "- Architecture overhauls (extensions, plugins, new connection methods)" under "Things we are explicitly NOT interested in (and we will auto close)". It does let a user add things at run time in narrower ways: MCP servers, agents from a public registry (`docs/user/providers-acp.md:9`), its experimental Workflows, and a replacement for the whole desktop screen (`docs/user/custom-frontends.md:5`: "A custom frontend runs with your desktop permissions.").
- **Orca:** has a full plugin system, on by default. `src/shared/plugins/plugin-system-settings.ts:3`: "/** Master switch for the plugin system. On by default; false means no".
- **Class:** Orca only.
- **What forced it:** a sentence of `VISION.md`, line 122: "Those plugins (doesn’t matter if as regular plugins or MCPs) should be available to users via idk, github or an internal plugin/MCP “store” or something else and easy to install and use without restarting the app."
- **Following the apps would be:** the apps differ; what they share is that a user can add MCP servers without a restart or rebuild (inferred).

### D8. "What a module is", point 3, ADR 0010 and ADR 0012: a Module's package holds all its halves (message shapes, Host half, Client state, screen components)

- **DM Bench:** everything of one Module sits together, including its own pieces of screen state ("atoms", ADR 0012).
- **T3 Code:** splits by layer. A provider package holds the server half and plain client definitions, but message shapes sit in `packages/contracts`, client state in `packages/client-runtime`, and screen components in `apps/web` and `apps/mobile` (a search for `from "react"` in `packages/*/src` found nothing). `docs/internals/18_client-parity.md:27`: "`client-runtime` has no React: apps keep rendering, layout, React hooks and platform adapters" (design note, matches the search).
- **Orca:** also splits by layer: `src/main`, `src/shared`, `src/renderer`, `mobile`. `docs/ARCHITECTURE.md`, "Where does X go?": message shapes go to `src/shared/rpc-contract/`, host behaviour to `src/main/runtime/`, UI to `src/renderer/src/components/`, UI state to `src/renderer/src/store/` (design note).
- **Class:** neither, solved differently.
- **What forced it:** nothing recorded. ADR 0010 states it ("A Module's package holds all its halves") without a separate reason.
- **Following the apps would be:** one shared package for message shapes, one for shared client logic, the Host code in the Host, the screens in each app (inferred).

### D9. "What a module is", points 7 and 20 (main view), and ADR 0010: the frame has named places ("Slots") that a Module fills; the main view is one

- **DM Bench:** a view appears because a Module filled a Slot, not because the frame names it. A Slot is created when a Module needs it; slice 1 has one for the main view.
- **T3 Code:** the frame wires built-in views by name. `apps/web/src/components/chat/RightPanelSurfaceContent.tsx:278`: `case "diff":` inside the `switch` at line 255.
- **Orca:** the same. `src/renderer/src/app-shell/AppWorkspaceShell.tsx:122`: "{activeView === 'artifacts' ? <ArtifactsPage /> : null}". Plugins have named places of their own (the manifest's `contributes`), built-in pages do not use them.
- **Class:** neither, solved differently.
- **What forced it:** a sentence of `VISION.md`, line 39: "so when we change things, deactivate things, add things, delete things, they won't be able to negatively affect other parts of the app", through ADR 0010.
- **Following the apps would be:** a fixed list of view names and a `switch` or chain that draws each (inferred).

### D10. "What a module is", point 9, and ADR 0010: every Module can be switched off while DM Bench runs, except the ones it cannot work without

- **DM Bench:** a switch per Module; its screens go and its Host half stops. Session view and at least one adapter stay on. Not built in slice 1.
- **T3 Code:** some parts have a live switch, not every part. Each provider instance can be turned off (`apps/server/src/provider/ProviderInstanceRegistry.ts:265`: "if (entry.enabled === false || rawConfigEnabled === false) {"), and a few trial features have a setting (`packages/contracts/src/settings.ts:1673`: "workflowsEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),").
- **Orca:** the same pattern. Plugins can be turned off; so can some built-in features such as bots: the screens go (`src/renderer/src/components/settings/navigation/settings-navigation-bots-sections.ts:62`: "if (isWebClient || !botsEnabled) {") and the host refuses (`src/main/bots/bot-team-policy.ts:24`: "throw new BotsDisabledError()"). Git, editor, chat and others have no switch I found.
- **Class:** neither, solved differently (judgement: both switch some parts off; neither promises it for every part).
- **What forced it:** a sentence of `VISION.md`, line 39: "when we change things, deactivate things, add things, delete things, they won't be able to negatively affect other parts".
- **Following the apps would be:** a switch only for harnesses, plugins and particular features where someone asked for one (inferred).

### D11. ADR 0011 and "What a module is", point 13: a Plugin's program runs in a process of its own, never in the Host

- **DM Bench:** a crash or endless loop in a Plugin cannot stop the Host. This protects DM Bench, not the user's files.
- **T3 Code:** no plugins. The nearest thing, its experimental Workflows, loads the user's file into the server itself: `apps/server/src/workflows/WorkflowRuntime.ts:189`: "const loaded = (await evaluating.run(evaluation, () => import(url))) as {".
- **Orca:** a separate process per plugin. `src/main/plugins/workers/parent-process/plugin-host-process.ts:60`: ": fork(entryPath, [], {". Like DM Bench, it does not fence that program off from the user's files (`docs/site/content/docs/plugins/overview.mdx:60`: "A worker runs Node.js code with full access to your computer.").
- **Class:** Orca only. T3 Code loads user code into the server.
- **What forced it:** nothing recorded beyond the session's reason, ADR 0011: "the Host runs Harnesses with the user's full access and has to keep working when a Plugin fails. Orca is built this way".
- **Following the apps would be:** the apps differ; what they share is that added code runs with the user's full rights (inferred).

### D12. ADR 0011 and "What a module is", point 13: a Plugin's screen part runs in a sandboxed frame, never in the interface's own page

- **DM Bench:** a Plugin's screen is drawn in a walled-off frame inside the window.
- **T3 Code:** no plugin screens. It does use a walled-off frame for another kind of outside screen, the small apps that MCP servers send: `apps/web/src/components/chat/McpAppFrame.tsx:557`: `sandbox="allow-scripts allow-forms"`.
- **Orca:** yes. On the desktop an Electron webview (`docs/reference/plugin-isolated-frames.md:14`: "Every plugin frame on desktop is an Electron `<webview>`:"), in a browser `src/renderer/src/components/plugins/frames/plugin-frame-element.tsx:145`: 'sandbox="allow-scripts"'.
- **Class:** Orca only. T3 Code has no plugins, though it walls off MCP apps the same way.
- **What forced it:** nothing recorded beyond the session's reason: ADR 0011, "the Host runs Harnesses with the user's full access and has to keep working when a Plugin fails. Orca is built this way".
- **Following the apps would be:** what they share is that screen code from outside DM Bench runs in a walled-off frame (inferred).

### D13. ADR 0011 and "What a module is", point 13: both parts of a Plugin reach DM Bench only through a declared door

- **DM Bench:** a Plugin can ask DM Bench only for what a published interface offers.
- **T3 Code:** no plugins, so no such door for them.
- **Orca:** yes, a host interface with declared permissions. `docs/reference/plugin-host-api.md:7`: "Every call is checked against the capabilities the user approved". The limit is real for screen parts; a plugin's program is an ordinary program on the machine and Orca's own approval screen says it can "control Orca, including your terminals and agents" (seen in the running app by the earlier probe, `references/snapshots/2026-12-24/orca-plugin-probe/report.md`, section 2).
- **Class:** Orca only.
- **What forced it:** nothing recorded beyond the session's reason: ADR 0011, "the Host runs Harnesses with the user's full access and has to keep working when a Plugin fails. Orca is built this way".
- **Following the apps would be:** nothing shared: T3 Code has no plugins (inferred).

### D14. "What a module is", points 2 and 19: the session view is a Module, and slice 1 has it and the Claude Code adapter as its two Modules

- **DM Bench:** the chat screen is not part of the Core. It is the first Module. Slice 1 has exactly two Modules: it and the Claude Code Harness Adapter (the adapter half is covered under point 10).
- **T3 Code:** the chat is an ordinary folder of the web app that other features import and that imports others. `apps/web/src/components/settings/AcpRegistrySearchStep.tsx:34`: `import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";`.
- **Orca:** the chat screen is a folder of the one app and imports from other features. `src/renderer/src/components/native-chat/usage/use-native-chat-usage-reset-authority.ts:6`: "import { hasExhaustedUsageWindow } from '../../status-bar/usage/usage-row-actions'".
- **Class:** neither, solved differently.
- **What forced it:** nothing recorded. ADR 0010 gives the session's reason: with the view inside the Core, "The Slots would then be built with nothing filling them, or added later when the second Module arrives. As the first Module, the session view proves the rule in vertical slice 1."
- **Following the apps would be:** the chat screen is part of the app's frame and is never treated as a removable part (inferred).

### D15. "What a module is", point 8, and ADR 0010: each Module keeps its own data and the Core never reads it

- **DM Bench:** a Module's stored data is separate from the Core's and from other Modules'.
- **T3 Code:** one database with one numbered list of changes for all features. `apps/server/src/persistence/Migrations.ts:520`: `[181, "RefreshEscapeSearchText", …]` in the single `migrationEntries` list (line 22).
- **Orca:** one profile store for the built-in features, with a named section ("domain") per area in one table. `src/main/persistence/profile-state/database/profile-state-database-schema.ts:19-20`: "CREATE TABLE IF NOT EXISTS profile_state_documents (" "domain TEXT PRIMARY KEY NOT NULL, payload TEXT NOT NULL,". The chat record has its own database files (`src/main/native-chat/agent-session-journal/database/journal-database.ts:75`: "db: new Database(dbPath, {"). Only plugins get a folder each (`src/main/plugins/discovery/plugin-discovery.ts:88`: "return join(userDataPath, 'plugins-data')").
- **Class:** neither, solved differently. Orca does it for plugins only.
- **What forced it:** a sentence of `VISION.md`, line 39: "so when we change things, deactivate things, add things, delete things, they won't be able to negatively affect other parts of the app", through ADR 0010.
- **Following the apps would be:** one database for the whole Host with tables or named sections per feature (inferred).

### D16. "What a module is", point 6: the Core never names a Module, except in one list per program

- **DM Bench:** the central code does not know which Modules exist; one list per program registers them.
- **T3 Code:** has one list for drivers (`builtInDrivers.ts:31`), and names parts elsewhere in central code too. The right-hand panel is a fixed list of names (`apps/web/src/rightPanelStore.ts:23`: "const RIGHT_PANEL_KINDS = [") drawn by a `switch` (`apps/web/src/components/chat/RightPanelSurfaceContent.tsx:255`: "switch (surface.kind) {").
- **Orca:** the frame names each page. `src/renderer/src/app-shell/AppWorkspaceShell.tsx:120`: "{activeView === 'settings' ? <Settings /> : null}", followed by eight more such lines.
- **Class:** neither, solved differently. For harness drivers alone, both do keep a registration list (see the entry for points 7 and 20, harness side).
- **What forced it:** a sentence of `VISION.md`, line 39: "so when we change things, deactivate things, add things, delete things, they won't be able to negatively affect other parts of the app".
- **Following the apps would be:** a registration list for harness drivers, and built-in screens named directly in the frame (inferred).

### D17. "What a module is", point 3, and ADR 0010: each Module is its own package with listed entry points

- **DM Bench:** one workspace package per Module, which states which files others may import.
- **T3 Code:** does this for harness drivers and code hosts, not for screen features. `packages/provider-pi/package.json:6-9` lists `"./client"`, `"./settings"`, `"./server"`, `"./server/driver"`. Chat, settings, pull requests and the rest are folders under `apps/web/src/components/`. Claude, Codex and Antigravity drivers are not packages (see point 10).
- **Orca:** one package. `pnpm-workspace.yaml:4-9` lists only four Windows add-ons and `src/packages/*` (a process starter), not features.
- **Class:** T3 Code only, and only for part of what DM Bench calls Modules. Orca has folders in one package.
- **What forced it:** a sentence of `VISION.md`, line 39: "Also I imagine the whole system architecture of the app to be modular, plug and play".
- **Following the apps would be:** the apps differ; what they share is that screen features are folders inside one app (inferred).

### D18. "What a module is", point 18: Core, shared libraries and Modules are separate packages from the first commit

- **DM Bench:** the package borders exist before the first feature is written.
- **T3 Code:** separate packages for contracts, shared helpers, client state and many drivers (`pnpm-workspace.yaml:7`: "- packages/*"), with the server core and the screen features inside the apps. Whether this was so from its first commit cannot be seen: the clone holds one commit.
- **Orca:** one package (`pnpm-workspace.yaml:4-9` lists only Windows add-ons and `src/packages/*`).
- **Class:** T3 Code only, and in part. Orca has one package.
- **What forced it:** an earlier decision: point 3 (a Module is a package).
- **Following the apps would be:** start with few packages and split out drivers and shared code as they grow (inferred).

### D19. ADR 0012 and "What a module is", point 17: the state code holds no React, so the Phone App reuses it

- **DM Bench:** the code that holds state does not depend on the screen library, so phone and desktop share it.
- **T3 Code:** yes. `docs/internals/18_client-parity.md:27`: "`client-runtime` has no React: apps keep rendering, layout, React hooks and platform adapters" (and a search of `packages/client-runtime/src` for React imports found none).
- **Orca:** no. The store is made of React hooks (`src/renderer/src/store/create-chunked-store.ts:1`: "import { useStore, type StateCreator, type StoreApi, type UseBoundStore } from 'zustand'"), and the phone app shares none of it, only `src/shared` (`mobile/metro.config.js:43`).
- **Class:** T3 Code only.
- **What forced it:** an earlier decision: ADRs 0006 and 0009.
- **Following the apps would be:** the apps differ; both share message shapes and plain logic with the phone, and only T3 Code also shares the state (inferred).

### D20. "What a module is", point 4, for Harness Adapters: an adapter imports only the Core's public entry points and shared libraries

- **DM Bench:** an adapter may use the Core's published doors and shared libraries, nothing else.
- **T3 Code:** has this rule for provider packages. `docs/internals/03_providers.md:23-25`: "Server code imports only `@t3tools/provider-core/server/*`, contracts, and shared, reaching host capabilities through `ProviderHost` rather than `apps/server`." It is written prose; I found no lint rule for it in `vite.config.ts`. Three drivers (Claude, Codex, Antigravity) sit inside the server, where it cannot apply.
- **Orca:** no such rule. Agent code is folders under `src/main`, and they import each other: `src/main/codex/app-server/codex-app-server-connection.ts:5`: "import { createClaudeChildTreeReaper } from '../../claude/child-process/claude-agent-sdk-exit-proof'".
- **Class:** T3 Code only. Orca has nothing like it.
- **What forced it:** a sentence of `VISION.md`, line 39: "they won't be able to negatively affect other parts of the app and therefore also not the workflows that have been established with the Coding Agent CLIs already."
- **Following the apps would be:** the apps differ; they share no enforced limit on what agent code may import (inferred).

### D21. "What a module is", points 10 and 2, and ADR 0010: the Claude Code adapter is its own package from the first commit

- **DM Bench:** every Harness Adapter is a Module in its own package, the Claude Code one from the start.
- **T3 Code:** its written rule says so (`docs/internals/03_providers.md:22`: "Providers live in `packages/provider-<name>`"), and seven of its ten drivers are packages. The Claude driver is not: `apps/server/src/provider/builtInDrivers.ts:6`: `import { ClaudeDriver, type ClaudeDriverEnv } from "./Drivers/ClaudeDriver.ts";`. Codex and Antigravity are inside the server too.
- **Orca:** no. Claude code is a folder of the one app (`src/main/claude/`).
- **Class:** T3 Code only (judgement: its rule and its newer drivers, not its Claude driver). Orca uses a folder.
- **What forced it:** an earlier decision: ADR 0003 (no code outside an adapter checks which harness runs); ADR 0010 says the package and check make that rule mechanical.
- **Following the apps would be:** the Claude Code adapter starts as a folder inside the Host (inferred).

### D22. "What a module is", point 11, and ADR 0010: a check fails when a Harness's name appears in code outside its adapter's package

- **DM Bench:** a mechanical check, run on every commit, apart from the registration list.
- **T3 Code:** states the aim but does not check it. `docs/internals/03_providers.md:4-5`: "Orchestration and clients read declared capabilities, never provider names." Central code still names providers: `apps/server/src/orchestration-v2/Orchestrator.ts:2091`: `if (driver === "opencode" || driver === "antigravity") {`. None of its custom lint rules (`oxlint-plugin-t3code/rules/`) is about provider names.
- **Orca:** one narrow rule for one Claude value. `config/ast-grep/rules/claude-chat-entrypoint.yml:4`: "message: Keep the Claude identity literal in claude-chat-entrypoint.ts." No general name check among its rules; agent names are compared widely.
- **Class:** neither, solved differently.
- **What forced it:** an earlier decision: ADR 0003, which this makes mechanical (ADR 0010).
- **Following the apps would be:** a written rule to ask for capabilities instead of names, with no check, or a check for single values that caused trouble (inferred).

### D23. "What a module is", point 8, and ADR 0010: a Module reaches the Core's data only through the Core's public functions

- **DM Bench:** no Module reads or writes the Core's tables directly.
- **T3 Code:** provider packages reach the server through a declared door. `packages/provider-core/src/server/ProviderHost.ts:30`: "export class ProviderHost extends Context.Service<", which `03_providers.md:25` requires "rather than `apps/server`". Features inside the server are not held to this.
- **Orca:** plugins go through a host API, but built-in features use the central store directly, apart from the window and menu code named in `.oxlintrc.json:380`.
- **Class:** T3 Code only, for its packages. Orca has it for plugins and a few folders.
- **What forced it:** a sentence of `VISION.md`, line 39: "so when we change things, deactivate things, add things, delete things, they won't be able to negatively affect other parts of the app", through ADR 0010.
- **Following the apps would be:** the apps differ; both give outside or packaged parts a declared door and let inner code reach the store (inferred).

### D24. "What a module is", point 14: a Plugin fills the same Slots as a Module; there is one set of Slots

- **DM Bench:** built-in and added parts plug into the same named places.
- **T3 Code:** no plugins and no Slots.
- **Orca:** partly. Plugin panels appear in the same side bar as built-in tabs (`src/renderer/src/components/right-sidebar/activity-bar/use-right-sidebar-activity-items.ts:173`: "...getPluginPanelActivityItems("), but the two are declared separately: a fixed list for built-ins (`src/shared/ui-chrome/ui-chrome-types.ts:98`: "export const STATIC_RIGHT_SIDEBAR_TABS = [") and a special name form for plugins (line 117: "| `plugin:${string}`"). Built-in pages in the main area are wired by name.
- **Class:** neither, solved differently (judgement: Orca shares some visible places, not one mechanism).
- **What forced it:** nothing recorded.
- **Following the apps would be:** built-in parts wired by name, with extra places opened for plugins next to them (inferred).

### D25. ADR 0010: the Phone App's components later join each Module's package

- **DM Bench:** the phone screens of a Module will live in that Module's package too, not in a phone app folder.
- **T3 Code:** the phone screens are in the phone app, grouped by feature: `apps/mobile/src/features/` (folders `threads`, `diffs`, `review`, `settings` and more), for example `apps/mobile/src/features/threads/ThreadFeed.tsx`.
- **Orca:** the phone app is separate and only reaches the shared folder. `mobile/metro.config.js:43`: "config.watchFolders = Array.from(new Set([...(config.watchFolders ?? []), sharedRoot]))", where `sharedRoot` is `../src/shared` (line 6).
- **Class:** neither, solved differently.
- **What forced it:** an earlier decision: ADR 0009 (the Phone App is a second interface in React Native), which this sentence places.
- **Following the apps would be:** all phone screens live in the phone app and share only non-screen code with the desktop (inferred).

### D26. "What a module is", point 21, and ADR 0011: what fills a Slot can change while DM Bench runs, and the frame follows

- **DM Bench:** even in slice 1, the screen copes with a Slot's content appearing or vanishing without a restart.
- **T3 Code:** does it for provider instances only: when settings change they are rebuilt live (`apps/server/src/provider/ProviderInstanceRegistryHydration.ts:156`: "yield* mutator.reconcile(deriveProviderInstanceConfigMap(current));"). The list of drivers and the screen's views are fixed.
- **Orca:** does it for plugin contributions: panels appear and vanish live (`src/main/plugins/plugin-service.ts:214`: "// Notify before slow shutdown so feature-off unmounts panels immediately."). Built-in pages are fixed.
- **Class:** neither, solved differently (judgement: each app can change some of what fills its places; neither lets the main view or a built-in part be swapped).
- **What forced it:** an earlier decision: point 9 (switching Modules off while DM Bench runs); ADR 0011 keeps it true for Plugins.
- **Following the apps would be:** live change only for what a user can configure or install (inferred).

### D27. "What a module is", point 9, and ADR 0010: a switched-off Module's Session Items stay in the record and show in a plain fallback form

- **DM Bench:** items that a Module drew stay in the Session and are shown in a simple form while it is off.
- **T3 Code:** turning a provider off does not need this. The kinds of item and the code that draws them belong to the shared contracts and the apps, not to the provider package (no React code in `packages/provider-*`), so old items draw as before (inferred; not run).
- **Orca:** the same shape: chat items are drawn by the shared chat view whatever agent made them (`src/shared/agent-session/view/structured-agent-session-item-blocks.ts:33`: "export function itemBlocks(source: AgentJournalRenderItem): {"). Plugins cannot add item kinds (the manifest's `contributes` list has no such entry).
- **Class:** neither, solved differently: in both, switching a part off cannot take away the drawing of its items.
- **What forced it:** an earlier decision: point 3 (a Module holds its own screen parts), which together with switching off makes a fallback needed; ADR 0004 keeps every item in the record (the link is inferred).
- **Following the apps would be:** all item kinds are drawn by the shared chat view, so no fallback for a switched-off part is needed (inferred).

### D28. "What a module is", point 23: a Session Item of a kind the Client does not know shows in a plain fallback form

- **DM Bench:** an unknown item is still visible, in a simple form.
- **T3 Code:** shows nothing. Unknown items are dropped or skipped: `packages/contracts/src/orchestrationV2.ts:2513`: "// Dropping unknown rows validates every decoded row a second time." and, for live updates, `packages/client-runtime/src/state/threadStream.ts:64`: 'if (item.kind === "unknown-event") return { ...state, sequence: item.sequence };'.
- **Orca:** shows nothing. `src/shared/agent-session/view/structured-agent-session-item-blocks.ts:117`: "// Turn records are timing only; unknown newer-host kinds must not become text." followed by `return null` (line 124); `agent-session-journal-open-union.ts:28`: "Keep unknown nonblank tags as-is for readers to skip."
- **Class:** neither, solved differently: both keep working and leave the unknown item out.
- **What forced it:** an earlier decision: point 9 ("show in a plain fallback form"), ADR 0010.
- **Following the apps would be:** a Client silently leaves out an item it does not understand (inferred).

### D29. "What a module is", point 22: the Core starts and works with any set of Modules, and a test runs it with none

- **DM Bench:** a test starts the central part with no Module at all.
- **T3 Code:** has no Core and Modules to run that way. Its closest thing is building the driver registry empty in a test helper: `apps/server/src/provider/ProviderRegistry.test.ts:127-128`: "ProviderInstanceRegistry.makeProviderInstanceRegistry<never>({" "drivers: [],".
- **Orca:** nothing of the kind for built-in parts; plugins can all be off (`plugin-system-settings.ts:3-4`). I searched its main-process tests for an empty adapter list and found none.
- **Class:** neither, not in the apps.
- **What forced it:** an earlier decision: point 9 (ADR 0010: "What fills a Slot can therefore change while DM Bench runs, and the Core starts and works with any set of Modules, with none too.").
- **Following the apps would be:** no such test; the app is always started with its built-in parts (inferred).

### D30. ADR 0011: the window's plugin switch must not turn a full-access Plugin back on without the approval the command line asks for

- **DM Bench:** a fault seen in Orca that DM Bench's design is to avoid.
- **T3 Code:** no plugins.
- **Orca:** its command line asks again, its window does not. Command line: `src/main/plugins/cli/plugin-cli-approval.ts:79`: "if (consented && !disabled) {" — only an approved plugin that is still on skips the approval. Window: `src/main/plugins/activation/plugin-enablement.ts:153`: "disabled.delete(pluginKey)" — it removes the "off" mark and the approval stored from the first time applies. A plugin never approved, or changed since, does get the review dialog (`src/renderer/src/components/plugins/list/PluginsSettingsSection.tsx:259-263`: "enabling never grants consent, so a plugin that was never approved comes back pending; open its review").
- **Class:** neither, solved differently (judgement: Orca's command line does it, its window does not).
- **What forced it:** nothing recorded beyond the session's observation: ADR 0011, "Two faults seen in Orca are to be avoided when the door is designed".
- **Following the apps would be:** turning an already approved plugin back on in the window needs no second approval (inferred).

### D31. "What a module is", point 15, and ADR 0011: a Plugin is a third kind of thing, and may bring an MCP server with it

- **DM Bench:** a Plugin adds to DM Bench itself and can also carry an MCP server for the Harnesses.
- **T3 Code:** has MCP servers and skills but no plugins.
- **Orca:** yes. `docs/reference/plugin-manifest.md:49`: "`contributes.mcpServers` … MCP servers Orca offers to the agents it launches on this host", and `src/main/mcp-servers/mcp-plugin-server-sync.ts:1`: "// The servers approved plugins add, kept in the host's list as entries marked with their plugin".
- **Class:** Orca only.
- **What forced it:** nothing recorded.
- **Following the apps would be:** MCP servers and skills are added on their own; T3 Code has nothing that bundles them (inferred).

### D32. "What a module is", point 12: room is left for a Plugin that brings a Harness, and it is not designed

- **DM Bench:** a later Plugin may add a Harness; nothing is designed yet.
- **T3 Code:** no plugins. A user can add an agent at run time in another way, through the public ACP registry or a local command (`docs/user/providers-acp.md:9`: "**From the ACP Registry**: Open **Settings → Providers → Add provider** …").
- **Orca:** does exactly this: the place is reserved and empty. `docs/reference/plugin-manifest.md:50`: "| `contributes.agentHarnesses` | any[] | no | 1.4.245 | Reserved for coding-agent harness definitions; must be empty until their format is defined. |" (design note generated from its code).
- **Class:** Orca only. T3 Code adds new agents through a protocol, not a plugin.
- **What forced it:** nothing recorded.
- **Following the apps would be:** the apps differ; both can gain a new agent without a new built-in adapter in some form (T3 Code already, Orca planned) (inferred).

### D33. ADR 0011: switching a Plugin off must not wait while its looping program is being restarted

- **DM Bench:** a second fault seen in Orca that is to be avoided.
- **T3 Code:** no plugins.
- **Orca:** in the earlier probe of the running app, switching off usually took a few seconds, but waited about 45 seconds while Orca was restarting a looping development plugin (`references/snapshots/2026-12-24/orca-plugin-probe/report.md:50`: "`orca plugin disable` returned after 44.9 s"). Not re-run, and I did not trace the cause in code.
- **Class:** neither, solved differently (judgement: Orca has the behaviour DM Bench wants except in this one case).
- **What forced it:** nothing recorded beyond the session's observation (quoted above).
- **Following the apps would be:** accepting Orca's wait in that case (inferred).

## 3. Follows both apps

### "What a module is", point 1, and ADR 0010 (rejected option "our own parts behind the Plugin wall"): the parts DM Bench ships are compiled in and trusted

- **Class:** both.
- **T3 Code:** `apps/server/src/provider/builtInDrivers.ts:31`: "export const BUILT_IN_DRIVERS: ReadonlyArray<AnyProviderDriver<BuiltInDriversEnv>> = [" (a list fixed when the app is built).
- **Orca:** `src/main/runtime/agent-session/installation/structured-agent-runtime-metadata.ts:194`: "export const STRUCTURED_AGENT_RUNTIME_CATALOG: readonly StructuredAgentRuntimeCatalogEntry[] = [". Its own code runs inside the app; only two theme plugins (data, no code) ship through the plugin system (`resources/plugins/launch/bundled-plugins.json`).

### "What a module is", points 7 and 20 (Harness): there is a named place on the Host that a Harness Adapter fills

- **Class:** both.
- **T3 Code:** `packages/provider-core/src/server/driver.ts:144` declares the driver interface and `apps/server/src/provider/builtInDrivers.ts:31` the list that fills it: "export const BUILT_IN_DRIVERS: ReadonlyArray<AnyProviderDriver<BuiltInDriversEnv>> = [".
- **Orca:** `structured-agent-runtime-metadata.ts:194`: "export const STRUCTURED_AGENT_RUNTIME_CATALOG: …", one common adapter interface, and a `switch (entry.kind)` that picks the factory (`structured-agent-runtime-registrations.ts:288`).

### "What a module is", point 9, and ADR 0010: a switched-off Module's data stays

- **Class:** both.
- **T3 Code:** `packages/contracts/src/settings.ts:1669`: "groups and refuses agent edits; threads keep their group."
- **Orca:** disabling a plugin only records it as off: `src/shared/plugins/plugin-system-settings.ts:9-10`: "Qualified plugin keys (`publisher.id`) the user disabled. Discovered plugins stay listed but are not activated." For bots, I found no code that deletes bot data when the switch goes off (inferred).

### "What a module is", point 9, and ADR 0010: the Host holds the on/off switch, so it is the same on every Client

- **Class:** both.
- **T3 Code:** the switch is a server setting. `packages/contracts/src/settings.ts:1786`: "providerInstances: Schema.Record(ProviderInstanceId, ProviderInstanceConfig).pipe(" inside `ServerSettings` (line 1535).
- **Orca:** the host sends it to clients. `src/main/runtime/client/settings/runtime-client-settings-shape.ts:118`: "botsEnabled: isBotsEnabled(settings),".

### "What a module is", point 10: the adapters are listed in one place

- **Class:** both.
- **T3 Code:** `apps/server/src/provider/builtInDrivers.ts:31`: "export const BUILT_IN_DRIVERS: …" (line 33 is `ClaudeDriver,`).
- **Orca:** `structured-agent-runtime-metadata.ts:194`: "export const STRUCTURED_AGENT_RUNTIME_CATALOG: …" (line 213 is `kind: 'claude',`). Its terminal agents, which DM Bench has no counterpart for, are listed elsewhere.

### "What a module is", point 15, and ADR 0011: an MCP server or a skill adds to a Harness, and DM Bench passes it on

- **Class:** both.
- **T3 Code:** `docs/user/tools.md:3`: "T3 Code can add MCP servers to the agent sessions on an environment and hide skills from its"; in code, `apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:2033`: "const mcpServers = stdio?.servers ?? originalServers;".
- **Orca:** `src/main/mcp-servers/mcp-host-list-launch.ts:1-2`: "Reading the host's MCP server list for a launch: each server's agent and workspace switches, and the servers a new session gets."

### "What a module is", point 24, and ADR 0010: the import and name rules are checked mechanically on every commit

- **Class:** both (for checking the rules they do have; which rules is points 4, 5, 6 and 11).
- **T3 Code:** a commit hook (`.vite-hooks/pre-commit:1`: "vp staged", which lints per `vite.config.ts:394-396`) and CI (`.github/workflows/ci.yml:124`: "run: vpr check").
- **Orca:** a commit hook (`.husky/pre-commit:2`: "lint-staged --quiet", `package.json:428`: "\"oxlint --no-error-on-unmatched-pattern\",") and CI (`.github/workflows/pr.yml:312`: "bun config/scripts/static-analysis/process-boundaries/check-import-boundaries.mjs", line 335 runs oxlint).

## 4. No decision to compare

- "What a module is", point 16, and ADR 0011: the manifest, trust levels, door functions and store are left for later.
- "What a module is", point 25, and ADR 0011: what slice 1 does not build is DM Bench's own build order.
- ADR 0011, consequences on memory cost and on the wall not protecting the user's files: facts about the wall (the choice itself is D11 to D13).
- ADR 0012, consequence that atoms are documented more thinly than Zustand: a fact.

## 5. Corrections

**C1. The waiting one: "that phone app uses atoms only" (ADR 0012; issue 9, "The phone app uses atoms only").**

- ADR 0012: "T3 Code holds everything from its server in atoms, in a package its phone app shares, and that phone app uses atoms only."
- What the code shows: the phone app has no second state **library** (`apps/mobile/package.json:56` lists `@effect/atom-react`, no Zustand, and a search for Zustand imports in `apps/mobile/src` found none). It does hold much state outside atoms, in React's own tools. `apps/mobile/src/features/threads/ThreadFeed.tsx:1717`: `const [expanded, setExpanded] = useState(props.initiallyOpen);`. `ThreadFeed.tsx:3765-3767`: `const [interactionState, setInteractionState] = useState<{` … `readonly expandedWorkGroups: Record<string, boolean>;` (which rows are unfolded or copied). The same file reads live reply text from an atom (line 2230: `const liveText = useAtomValue(`). Across the phone app's non-test files my search found `useState` calls in 302 files, `createContext` in 45 and `useSyncExternalStore` in 39. The earlier reviewer was right.
- What the sentence should say: "T3 Code holds what its server reports in atoms, in a package its phone app shares. Its phone app uses no second state library; what only one screen needs, such as which rows are unfolded, it keeps in React's own state."
- What this leaves open for Daniel: ADR 0012 says the Client "keeps all its state in Effect's atoms". Neither app keeps screen-only state in a state library, and the ADR does not say whether React's own state is allowed for it (inferred).

**C2. ADR 0012: "Zustand for everything, as Orca has in one store of 53 slices".** Completed. The one main store does have 53 slices (`src/renderer/src/store/index.ts:126-178`), and there are about 30 smaller Zustand stores beside it, for example `src/renderer/src/store/appearance/theme-background.ts:4`: "export const useThemeBackgroundStore = create<{ active: boolean }>()(() => ({ active: false }))". Screens also use React's own state widely.

**C3. ADR 0011: "the switch in the window turned a full-access plugin back on without the approval the command line asked for."** True in the code, and one thing is missing: the window reuses the approval given the first time. A plugin that was never approved, or whose files or permissions changed, gets the review dialog. `PluginsSettingsSection.tsx:259-260`: "// Why: enabling never grants consent, so a plugin that was never approved comes back" "// pending; open its review instead of silently flipping the row back to `Needs review`." (see D30).

**C4. ADR 0010: "where T3 Code and Orca wire their built-in parts into the frame by name."** True for screens. Not for Harness drivers: both put those into a list behind one common interface (`builtInDrivers.ts:31`; `structured-agent-runtime-metadata.ts:194`), which is what a Slot for a Harness is.

**C5. ADR 0010: "T3 Code's packages have import rules, yet the features inside its web app import each other freely".** Completed. The package rules do not stop one package from using another: `source-control-bitbucket-data-center/src/shared/icon.ts:1` imports from `source-control-bitbucket`, and three provider packages build on `provider-acp`. The lint rules in `vite.config.ts` concern import paths and keeping server and screen code apart; the rule about what provider packages may import is prose (`03_providers.md:23-25`). The second half is confirmed, and Orca's "several hundred import links" is too (my count: 641 linked folder pairs).

**C6. ADR 0010: "Our own parts behind the Plugin wall as well … Neither app does it".** True for program code. Completed: Orca ships two of its own theme plugins through the plugin system (`resources/plugins/launch/bundled-plugins.json`), data only, with no process.

**C7. Issue 9, table "Facts behind the decision", T3 Code plugins: "None."** True for plugins. Completed: T3 Code also lets a user replace the whole desktop screen with their own build (`docs/user/custom-frontends.md:5`: "A custom frontend runs with your desktop permissions.") and add agents from a public registry at run time (`docs/user/providers-acp.md:9`).

Checked and found to hold: "Claude, Codex and Antigravity adapters still sit inside its server" (`builtInDrivers.ts:6` and neighbours); T3 Code loads Workflows into its server (`WorkflowRuntime.ts:189`); T3 Code closes plugin pull requests (`CONTRIBUTING.md:28`); T3 Code mirrors one Zustand store into an atom (`apps/web/src/composerDraftStore.ts:4967`); a search of T3 Code's `docs/`, `AGENTS.md` and `CLAUDE.md` found no mention of Zustand, so "records no reason" stands as far as those files go; Orca's phone app shares none of the desktop store.

## 6. Not read, not found, unsure

**Basis.** Nothing was run. T3 Code clone at `fa1b6d7f`, Orca at `bcf5e20a`, both of 24 December 2026 with one commit of history each, so "from the first commit" (D18) cannot be checked. Statements marked "design note" come from the apps' documents. Orca's memory figures, its approval-dialog wording and the 45-second wait are observations from the earlier probe report, not re-run.

**Not read.** T3 Code's `apps/mobile-nitro` (the phone client meant to replace `apps/mobile`) was only searched: it uses `@effect/atom-react` (`apps/mobile-nitro/package.json:19`), my search found no Zustand import and `useState` in 164 files, which matches C1. D4 and C1 otherwise rest on `apps/mobile`. Orca's `cloud/` and `native/`. Most of both apps' feature code: the findings on imports rest on searches, my folder count and the cited lines. I did not check whether any Zustand store in T3 Code's web app also keeps a copy of server data.

**Absence claims, how firm.**
- "No lint rule between features": searched the import-restriction blocks of T3 Code's `vite.config.ts` and Orca's `.oxlintrc.json`, `config/oxlint*.json` and `config/ast-grep/rules`. Fairly firm.
- "No switch for Git, editor or chat" (D10): searched the settings definitions for a few obvious names only. Weak.
- "No test that runs with no adapters" (D29): a few search patterns. Weak.
- "No code deletes bot data when bots are turned off": not searched exhaustively.
- "Old items still draw when a provider is off" and D27 in general: inferred from where the drawing code sits.

**Counts** (folder-to-folder imports, `useState` files, Zustand stores) are from my own text searches and are estimates. The folder count follows relative and alias imports, leaves out tests and `ui/`, and ignores files directly in `components/`.

**Judgement calls on the class.**
- D3 (Core with Modules): could be "T3 Code only" if its provider and code-host packages are taken as the whole idea.
- D4 (atoms for device state): T3 Code's phone app alone would make it "T3 Code only".
- D10 (switch off any part): both apps switch some parts off.
- D21 (Claude adapter as a package): could be "neither" because T3 Code's Claude driver is not a package.
- D24 (same Slots) and D26 (live change): Orca's plugin places come close.
- D30 and D33 (Orca's faults): Orca does what DM Bench wants on one path or in most cases.
- D5 (server data in atoms) is firm; D17 (a package per part) covers only part of what DM Bench calls Modules.

**Assumption.** Point 19 (slice 1's two Modules) is treated in one entry with point 2 (D14), and point 20 with point 7 (D9 and the Harness-slot entry in part 3), because they record the same decisions.

## Progress

All lines done.

- ADR 0010: Core, Modules, package rule (with points 1-6, 18): done (D1, D2, D3, D17)
- ADR 0010: Slots, own data, switching off, checks (with points 7-11, 21, 22, 24): done
- ADR 0010: rejected option "our own parts behind the Plugin wall": done (both)
- ADR 0010: consequence "the Phone App's components join the package later": done (D25)
- ADR 0011: Plugin wall (with point 13): done (D11, D12, D13)
- ADR 0011: there are Plugins, not only Modules (with point 1): done (D7)
- ADR 0011: two Orca faults to avoid: done (D30, D33)
- ADR 0011: remaining consequences: done (part 4; points 15, 16)
- ADR 0012: atoms only (with point 17): done (D4, D5)
- ADR 0012: state code holds no React, each Module holds its own atoms: done (D19, D8)
- point 1: done (D3, D7, part 3)
- point 2: done (D14; adapter half D21)
- point 3: done (D17, D8)
- point 4: done (D20, D2)
- point 5: done (D1, D6)
- point 6: done (D16)
- point 7: done (D9, part 3)
- point 8: done (D15, D23)
- point 9: done (D10, D27, part 3 twice)
- point 10: done (D21, part 3)
- point 11: done (D22)
- point 12: done (D32)
- point 13: done (D11, D12, D13)
- point 14: done (D24)
- point 15: done (D31, part 3)
- point 16: done (no decision to compare)
- point 17: done (D4, D5, D19)
- point 18: done (D18)
- point 19: done (D14)
- point 20: done (D9, part 3)
- point 21: done (D26)
- point 22: done (D29)
- point 23: done (D28)
- point 24: done (both)
- point 25: done (no decision to compare)
