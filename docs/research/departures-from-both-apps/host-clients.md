# Departures from both apps: the Host, its Clients and running DM Bench during development

Read in the clones under `references/`: T3 Code at `fa1b6d7f`, Orca at `bcf5e20a`. Nothing was run, so every statement about an app means "read in its code" or, where the path is under `docs/` or is a README-like file, "read in its note or manual". Paths are relative to the app's own clone. Conclusions of mine are marked "inferred".

Words used below:

- **Host, Client, Window, Shell, Remote**: as in `GLOSSARY.md`.
- **WebSocket**: a connection that stays open, so both sides can send at any time.
- **RPC**: one program calling a function in another program over a connection. **Effect RPC** is the library's version of that.
- **IPC**: the message channel Electron (the desktop toolkit all three use) provides between its window and its main program.
- **Git worktree**: a second working folder of the same repository.
- **Migration**: a change to the layout of the database when a new version starts.

"Issue 7" is the ticket "The split between host and remote". "Issue 21" is "Running DM Bench during development".

## Progress

- ADR 0005 / issue 7 p1a: Host is its own program, Window is one more Client: done, T3 Code only
- ADR 0005 / issue 7 p1b: small local channel for host-machine-only things: done, T3 Code only
- ADR 0005 / issue 7 p2a: Shell starts the Host and stops it on quit: done, T3 Code only
- ADR 0005 / issue 7 p2b: closing the Window leaves both running: done, neither solved differently
- ADR 0005 / issue 7 p2c: Host never depends on a Window: done, both
- ADR 0005 / issue 7 p3a: Host holds everything shared: done, both
- issue 7 p3b: chosen Model held on the Host: done, both
- issue 7 p3c: follow-up messages wait on the Host: done, both
- ADR 0005 / issue 7 p4a: a device keeps three things: done, both
- ADR 0005 / issue 7 p4b: anything else is a copy the Host replaces: done, neither solved differently
- ADR 0005 / issue 7 p5: shared state, not a mirrored screen: done, both
- ADR 0005 / issue 7 p6a: only the Host changes shared state: done, both
- ADR 0005 / issue 7 p6b: the sending Client also shows only what the Host reports: done, neither solved differently
- issue 7 p7a (ADR 0008 consequence): numbered changes, catch up or fresh copy: done, both
- issue 7 p7b: the Client sends back a bare number: done, neither solved differently
- ADR 0005 / issue 7 p8: a repeated request is carried out once: done, both
- ADR 0005 / issue 7 p9a: first answer to a Harness Request wins: done, both
- ADR 0005 / issue 7 p9b: Host records which Client sent each message and answer: done, Orca only
- ADR 0005 / issue 7 p10a: connection carries a version, Host says what it supports: done, both
- ADR 0005 / issue 7 p10b: messages are only ever extended: done, neither solved differently
- ADR 0005 / issue 7 p11a: everything belongs to one Host, ids cannot collide: done, T3 Code only
- ADR 0005 / issue 7 p11b: nothing else built for several Hosts: done, neither solved differently
- ADR 0014 / issue 7 p12a: Host does its own Pairing; Tailscale is only a route: done, both
- ADR 0014 / issue 7 p12b: one-time Pairing Link, per-device revocable access: done, both
- ADR 0014 / issue 7 p13a: every request is checked: done, both
- ADR 0014 / issue 7 p13b: only full control exists for now: done, neither solved differently
- ADR 0014 / issue 7 p14a: the Window is not exempt: done, T3 Code only
- ADR 0014 / issue 7 p14b: slice 1 Host reachable only from its own machine: done, both
- ADR 0008 a: Effect RPC as the protocol: done, T3 Code only
- ADR 0008 b: one WebSocket per Client, the Window included: done, T3 Code only
- ADR 0008 c: plain HTTP on the same port for large content: done, T3 Code only
- issue 21 p1a: Installed Copy, Development Copies beside it: done, both
- issue 21 p1b: Installed Copy stays until Daniel replaces it: done, both
- issue 21 p1c: Development Copy has own name, icon, data: done, both
- issue 21 p2a: Installed Copy starts by double-click: done, both
- issue 21 p2b: build, update, go back are scripts an agent runs: done, neither solved differently
- issue 21 p3a: Installed Copy built on Daniel's Mac from main: done, neither solved differently
- issue 21 p3b: no download, no signing; releases and updater later: done, neither solved differently
- issue 21 p4a: an update never stops the running copy: done, both
- issue 21 p4b: the swap happens at the next quit: done, neither solved differently
- issue 21 p5: keep the one replaced copy, rebuild older ones: done, neither solved differently
- issue 21 p6a: data not copied before a format change: done, neither solved differently
- issue 21 p6b: older copy refuses newer data and says so: done, both
- issue 21 p7a: Development Copy data inside its checkout: done, T3 Code only
- issue 21 p7b: starts empty, real data only on request: done, Orca only
- issue 21 p7c: code refuses to open the Installed Copy's data: done, neither solved differently
- issue 21 p8: several Development Copies at once: done, Orca only
- issue 21 p9: agent-started Development Copy stays hidden: done, Orca only
- issue 21 p10: both copies share the Harness's own files: done, both
- issue 21 p11: Git hooks in a worktree: done, no decision to compare
- issue 21 p12: two rules for agents: done, no decision to compare
- Correction: issue 4 sentence on Orca's window and process: done
- Corrections: app claims in ADR 0005, 0008, 0014: done
- Corrections: app claims in issue 7: done
- Corrections: app claims in issue 21: done

## 1. Count

51 entries.

- both: 22
- T3 Code only: 9
- Orca only: 4
- mix: 0
- neither, solved differently: 14
- neither, not in the apps: 0
- no decision to compare: 2

So 27 departures.

## 2. The departures

The order is by how much of DM Bench would be built differently, largest first. The order is my judgement (inferred).

### 1. ADR 0005 and issue 7, point 1a: the Host is its own program and the Window is one more Client

- **DM Bench:** the Host is a separate program. The Window uses the same connection a phone will use, with no private path for anything about a Project, a Session or a Harness.
- **T3 Code:** the same. `docs/internals/01_architecture.md:5-6`: "The desktop app bundles a server," / "but its renderer follows the same boundary."
- **Orca:** the host logic ("runtime") runs inside the desktop app by default, and the Window also has its own channels. `docs/ARCHITECTURE.md:54`: "By default it also hosts the runtime." `src/preload/api/projects/projects-bridge.ts:6`: "create: (args) => ipcRenderer.invoke('projects:create', args),". `src/renderer/src/runtime/files/mutations/runtime-file-mutation-client.ts:66`: "await window.api.fs.writeFile(" (a local file save takes a different path from a remote one). Orca can also run the same runtime without a window on a server (`docs/ARCHITECTURE.md:58`, see Corrections).
- **Class:** T3 Code only.
- **What forced it:** nothing recorded beyond the session's recommendation. The ADR's reason: "the phone and the browser come after the Window and must not end up on a second, weaker path".
- **Following the apps would be:** they differ; both have a method list that phones and other computers call, and Orca keeps the desktop's own Host inside the app with extra window channels (inferred).

### 2. ADR 0008a: the connection speaks Effect RPC

- **DM Bench:** Clients and Host talk with Effect RPC, a ready-made library for calling the Host's functions.
- **T3 Code:** the same library. `apps/server/src/ws.ts:173`: `import * as RpcGroup from "effect/rpc/RpcGroup";`
- **Orca:** its own request format over JSON, no Effect. `src/main/ipc/runtime.ts:143`: "const dispatcher = new RpcDispatcher({". `src/main/runtime/rpc/server/runtime-rpc-websocket-dispatch.ts:105`: "request = JSON.parse(rawMessage) as RpcRequest". A search for `"effect"` in Orca's `package.json` found nothing.
- **Class:** T3 Code only.
- **What forced it:** an earlier decision. The ADR: "The Host's methods are Effect code (ADR 0006)".
- **Following the apps would be:** they differ; what they share is a typed list of named methods, called with JSON over a connection (inferred).

### 3. Issue 21, point 3b: no download, no signing; releases with an updater come later

- **DM Bench:** the Installed Copy is not downloaded and not signed. Published releases and an automatic updater wait until signing for other people is in scope.
- **T3 Code:** people download an installer, and releases are signed and notarized (Apple's check). `docs/user/install.md:49`: "Choose your installer on the [download page](https://t3.codes/download) or install via a package manager:". `docs/operations/03_release.md:55`: "### Apple signing and notarization (macOS)".
- **Orca:** the same. `docs/site/content/docs/install.mdx:25`: "Silicon](https://github.com/stablyai/orca/releases/latest/download/orca-macos-arm64.dmg) ·". `config/electron-builder.config.cjs:1052`: "// Local macOS builds need no release credentials; hardening/notarization stay on explicit release paths."
- **Class:** neither, solved differently.
- **What forced it:** Daniel's own choice. He said: "if the cleanest was is releases then releases it is, as long as we don't need to do official apple app store stuff for that". He then chose the local build after being told that Electron's updater on macOS installs only signed apps.
- **Following the apps would be:** signed releases published online, downloaded once and then updated by an updater inside the app, which needs Apple's paid developer programme (that last part is from the ticket, not from the apps; inferred).

### 4. ADR 0005 and issue 7, point 11b: nothing else is built for a Client that knows several Hosts

- **DM Bench:** ids cannot collide, and nothing more is built for one Client using several Hosts.
- **T3 Code:** several machines in one Client is built. `docs/internals/01_architecture.md:27`: "**All environments** is an explicit bulk edit of currently connected servers, not a durable global" (an "environment" is a Host).
- **Orca:** also built. `src/preload/api/runtime/runtime-environments-bridge.ts:163`: "}): Promise<RuntimeRpcResponse<unknown>> => ipcRenderer.invoke('runtimeEnvironments:call', args),".
- **Class:** neither, solved differently.
- **What forced it:** nothing recorded. The record only says: "Nothing else is built for a Client that knows several Hosts."
- **Following the apps would be:** a Client that keeps a list of several Hosts and shows them side by side (inferred).

### 5. ADR 0008b: every Client, the Window included, uses one WebSocket

- **DM Bench:** one WebSocket carries the connection for every Client.
- **T3 Code:** the same. `apps/server/src/ws.ts:5183`: `"/ws",` and `:5261`: `}).pipe(Effect.provide(RpcSerialization.layerJson));`.
- **Orca:** phones and other computers use a WebSocket; its Window uses Electron's IPC and its command line a local socket. `docs/ARCHITECTURE.md:35`: "preload -- Electron IPC --> main"; `:38`: "cli -- Unix socket / named pipe --> main"; `:46`: "mobile -- WebSocket on the LAN --> main".
- **Class:** T3 Code only.
- **What forced it:** an earlier decision: ADR 0005 (no private path for the Window).
- **Following the apps would be:** they differ; in both, Remotes connect over a WebSocket (inferred).

### 6. ADR 0005 and issue 7, point 1b: a small local channel carries only what exists on the Host machine

- **DM Bench:** a channel between Window and Shell for such things as a folder picker or window controls, and nothing about Projects or Sessions.
- **T3 Code:** the same kind of bridge. `apps/desktop/src/preload.ts:271`: "pickFolder: (options) => ipcRenderer.invoke(IpcChannels.PICK_FOLDER_CHANNEL, options),". I saw no method for Projects or Sessions in that file.
- **Orca:** the local channel also carries Project and file operations. `src/preload/api/projects/projects-bridge.ts:5-6`: "list: () => ipcRenderer.invoke('projects:list')," / "create: (args) => ipcRenderer.invoke('projects:create', args),".
- **Class:** T3 Code only.
- **What forced it:** an earlier decision: issue 7 point 1a (ADR 0005).
- **Following the apps would be:** they differ; both use Electron's channel for dialogs and window controls (inferred).

### 7. ADR 0005 and issue 7, point 4b: whatever else a device stores is a copy that the Host's version replaces

- **DM Bench:** apart from unsent text, the open Session with its scroll position, and its own look, a device keeps only replaceable copies.
- **T3 Code:** the phone app also keeps messages the user sent while the Host was unreachable, and sends them later. `docs/user/composer.md:56`: "Mobile keeps local copies of draft attachments so you can preview them and queue messages offline. Uploads resume on reconnect, and drafts/queued messages survive app restarts and T3 Connect sign-out". `apps/mobile/src/state/thread-outbox-storage.ts:11`: `const THREAD_OUTBOX_DIRECTORY = "thread-outbox";`
- **Orca:** the same. `docs/site/content/docs/mobile.mdx:96`: "When the desktop is unreachable, chat sends queue on the phone and send in order when it reconnects." `mobile/src/session/native-chat/composer/delivery/mobile-native-chat-offline-sends.ts:18`: "/** A message sent while the desktop was out: it waits on the phone and never sat in the composer. */". Orca also restores unsaved file edits after the phone app is killed (same manual line).
- **Class:** neither, solved differently.
- **What forced it:** nothing recorded. The record says other stored data is "a copy for fast display".
- **Following the apps would be:** a phone may also hold a queue of messages typed while offline, which is not a copy of anything on the Host until it is sent (inferred). This matters only once there is a phone.

### 8. ADR 0005 and issue 7, point 6b: the Client that sent a request also shows only what the Host reports back

- **DM Bench:** "A Client sends a request and shows what the Host reports back, for its own requests too."
- **T3 Code:** the sending Client shows its message before the Host confirms it. `apps/web/src/components/chat/optimisticUserMessages.ts:12`: "* Messages shown before the server echoes them. An acknowledged message leaves `messages` in the".
- **Orca:** the same. `src/shared/agent-session/view/structured-agent-session-message-projection.ts:40`: "/** Client echo until host publication; an acknowledged read past recordedCursor supersedes it. */".
- **Class:** neither, solved differently.
- **What forced it:** nothing recorded. The record does not mention showing a message early, for or against. If the sentence was not meant to forbid it, this entry is `both`.
- **Following the apps would be:** the sender sees its own message at once, marked as not yet confirmed, and the Host's copy replaces it (inferred).

### 9. ADR 0014 and issue 7, point 13b: only full control exists for now

- **DM Bench:** every paired device may do everything. Narrower roles come later.
- **T3 Code:** access can be narrowed today. `docs/user/remote-access.md:147`: "- **Scoped tokens**: Pass `--scope <scope>` (repeatable) to `t3 pair`, `t3 auth pairing create`, or `t3 auth session issue` to restrict permissions".
- **Orca:** a phone gets a shorter list of allowed methods than another computer. `src/main/runtime/rpc/server/runtime-rpc-websocket-dispatch.ts:209`: "if (device.scope === 'mobile' && MOBILE_RPC_METHOD_ALLOWLIST.has(request.method)) {". `src/shared/remote-runtime/session-graph/runtime-session-contracts.ts:35`: "export type DeviceScope = 'mobile' | 'runtime'".
- **Class:** neither, solved differently.
- **What forced it:** nothing recorded. Reasons given: "so roles can come later without touching every request"; the ADR adds that a narrower level "is not a security boundary" while it can run a Harness.
- **Following the apps would be:** at least one narrower kind of access next to full control from the start of Remotes (inferred).

### 10. ADR 0014 and issue 7, point 14a: the Window is not exempt from the access check

- **DM Bench:** the Shell hands the Window its access at start; a connection without access gets nothing, also from the same machine.
- **T3 Code:** the same. `apps/desktop/src/backend/DesktopLocalEnvironmentAuth.ts:98`: "? config.bootstrap.desktopBootstrapToken", exchanged at `:110` by "return yield* bootstrapRemoteBearerSession({". `apps/desktop/src/preload.ts:176`: "ipcRenderer.invoke(IpcChannels.GET_LOCAL_ENVIRONMENT_BEARER_TOKEN_CHANNEL),".
- **Orca:** the Window's requests arrive over IPC with a fixed placeholder instead of a device token. `src/main/ipc/runtime.ts:175-176`: "id: 'desktop-ipc'," / "authToken: 'desktop-ipc',".
- **Class:** T3 Code only.
- **What forced it:** nothing recorded beyond the session's recommendation: "being on the Host machine is not proof of who a Client is".
- **Following the apps would be:** they differ; both check access on every network connection, the one from the same machine's other programs included (inferred).

### 11. Issue 21, point 3a: the Installed Copy is built on Daniel's Mac from `main` by a script

- **DM Bench:** a script an agent runs builds the everyday copy locally, with version number and commit.
- **T3 Code:** has a local build command, but the everyday app is the downloaded release (see entry 3). `docs/operations/00_development.md:86`: "Unsigned local builds write to `release/`:". I did not check whether a local T3 build carries the commit in its visible version.
- **Orca:** has a local build whose version carries time and commit, and the running app can install it. `config/scripts/desktop-distribution/macos/build-mac-local.mjs:16`: "const suffix = `local.${timestamp}.${sanitizedCommit}`". `docs/site/content/docs/install.mdx:78`: "| **Option+click** (macOS only) | Pick a **validated local macOS build** that passes Orca’s compatibility checks |". But the build must carry the same signature as the installed app: `src/main/local-builds/local-build-switch.ts:65-66` shows the message "The build must have the same valid code signature as Orca or installation will stop." The normal install is still the download.
- **Class:** neither, solved differently. "Orca only" would fit if Orca's optional local-build switch counts.
- **What forced it:** Daniel's own choice, as in entry 3.
- **Following the apps would be:** the everyday copy is a published release; a local build is for testing, or an opt-in way to replace it (inferred).

### 12. ADR 0005 and issue 7, point 2b: closing the Window leaves Shell and Host running

- **DM Bench:** closing the Window stops neither.
- **T3 Code:** true on macOS only. `apps/desktop/src/app/DesktopLifecycle.ts:328`: `if (environment.platform !== "darwin" && !(yield* Ref.get(state.quitting))) {` followed by `app.quit`. On Windows and Linux, closing the last window quits the app and its server.
- **Orca:** the same. `src/main/startup/quit/window-all-closed-quit-policy.ts:14`: "return options.platform !== 'darwin'". On Windows and Linux there is a setting, off by default, that hides to the tray instead: `src/main/window/main-window/main-window-close-lifecycle.ts:108`: "if (!['win32', 'linux'].includes(process.platform) || !canMinimizeOnClose()) {".
- **Class:** neither, solved differently. On macOS, the first platform, it is `both`. What would settle it: whether the point is meant for every platform.
- **What forced it:** nothing recorded.
- **Following the apps would be:** keep running on macOS, quit on Windows and Linux when the last window closes (inferred).

### 13. ADR 0005 and issue 7, point 2a: the Shell starts the Host and stops it on quit

- **DM Bench:** the Shell starts the separate Host program and ends it when the app quits.
- **T3 Code:** the same. `apps/desktop/src/backend/DesktopBackendManager.ts:580`: "const handle = yield* spawner.spawn(command).pipe(". `apps/desktop/src/app/DesktopApp.ts:173`: "(instance) => instance.stop({ timeout: DesktopBackendManager.BACKEND_QUIT_STOP_TIMEOUT }),".
- **Orca:** there is no separate Host to start on the desktop by default; the runtime is part of the app. `docs/ARCHITECTURE.md:54`: "By default it also hosts the runtime." Its terminal processes are detached and survive quit (`:56`).
- **Class:** T3 Code only.
- **What forced it:** nothing recorded.
- **Following the apps would be:** they differ; in both, quitting the desktop app ends the Host logic that runs the chats (inferred).

### 14. Issue 21, point 2b: building, updating and going back are scripts an agent runs

- **DM Bench:** Daniel never runs a command; an agent runs these scripts for him.
- **T3 Code:** the user updates with a button in the app. `docs/user/updating.md:9`: "Click the **Update** button at the bottom of the sidebar (web or desktop) to update outdated providers, behind servers, and the desktop app in one step."
- **Orca:** the user chooses in Settings. `docs/site/content/docs/install.mdx:64`: "Under **Settings → General → Updates**, choose **Check** to check without automatic installation, **Install** to download, install, and relaunch automatically, or **Off**".
- **Class:** neither, solved differently.
- **What forced it:** a sentence of `VISION.md`, line 59: "Displaying the terminal. I never want to see any terminal through our app." (The ticket: "The no-terminal bar holds for him during development too. Commands are for agents.")
- **Following the apps would be:** an update button inside DM Bench, with no agent needed (inferred).

### 15. ADR 0005 and issue 7, point 11a: every Project and Session belongs to exactly one Host

- **DM Bench:** one Host per Project and per Session, with ids that cannot collide between Hosts.
- **T3 Code:** the same. `packages/contracts/src/environment.ts:350-352`: "export const ScopedThreadRef = Schema.Struct({" / "environmentId: EnvironmentId," / "threadId: ThreadId,". Ids are random: `apps/web/src/lib/utils.ts:53`: "export const newThreadId = (): ThreadId => ThreadId.make(randomUUID());".
- **Orca:** one Project can be set up on several machines. `src/shared/project/project-types.ts:57`: "/** Monotonic timestamp of the latest portable config/member edit for field-wise cross-host merge. */"; `:105-110` shows "ProjectHostSetup" with both "projectId: string" and "hostId: ExecutionHostId".
- **Class:** T3 Code only.
- **What forced it:** nothing recorded.
- **Following the apps would be:** they differ; in both, each chat lives on one Host (inferred).

### 16. ADR 0008c: large content such as images travels over plain HTTP on the same port

- **DM Bench:** images and other large content go over ordinary web requests beside the WebSocket.
- **T3 Code:** the same. `apps/server/src/http.ts:838`: "export const layerAssetRoute = HttpRouter.add(" and `:920`: "export const layerAttachmentUploadRoute = HttpRouter.add(".
- **Orca:** sends files in pieces through the method channel, as text. `src/shared/rpc-contract/structured-agent-session/agent-session-attachment-params.ts:38`: "contentBase64: z" (with a maximum size per piece). Its HTTP server on that port serves the web page of the Client.
- **Class:** T3 Code only.
- **What forced it:** nothing recorded beyond the session's recommendation.
- **Following the apps would be:** they differ; no shared method beyond "large content needs special handling" (inferred).

### 17. Issue 21, point 4b: the new version is swapped in at the next quit

- **DM Bench:** the script puts the new version beside the running one, and quitting DM Bench swaps it in.
- **T3 Code:** an ordinary quit installs nothing; installing happens when the user says so, and then restarts the app. `apps/desktop/src/updates/DesktopUpdates.ts:1659`: "yield* electronUpdater.setAutoInstallOnAppQuit(false);".
- **Orca:** the same on macOS. `src/main/updater/lifecycle/updater-setup.ts:215`: "autoUpdater.autoInstallOnAppQuit = false". (Lines 213-214 allow install on quit for one kind of Linux package.)
- **Class:** neither, solved differently.
- **What forced it:** nothing recorded beyond the session's proposal; Daniel confirmed it: "1 to 4 seem fine to me". The ticket ties it to a probe: a running app replaced in place could open no new window.
- **Following the apps would be:** an explicit "install and restart" action; quitting alone changes nothing (inferred).

### 18. Issue 21, point 6a: the data is not copied before a new version changes its format

- **DM Bench:** no copy of the data is made before a format change.
- **T3 Code:** partly the same, partly not. For ordinary desktop upgrades I found no copy. But the background service copies the database before switching to a new server version: `docs/internals/07_server-updates.md:33-34`: "Refuse the update if a database snapshot will not fit on disk. The launcher copies the main file" / "under a WAL read transaction while the server runs". And its large change from version 1 to version 2 copied the old file into a new one instead of changing it: `apps/server/src/persistence/initializeV2Database.ts:62`: `const sourcePath = path.join(directory, "state.sqlite");`, with `:55`: "/** Its copied legacy tables remain the source for lazy transcript import. */" (that the old file stays untouched is inferred from the code, which copies from it).
- **Orca:** keeps copies of its profile database. `src/main/persistence/profile-state/backup/profile-state-pre-migration-backup.ts:13`: "/** Single live owner only: copy once before boot-time rewrites and preserve that original across boots. */" (marked in its line 1 as temporary). It also rotates backups: `backup/profile-state-backup-rotation.ts:11-12`: "const BACKUP_COUNT = 5" / "const BACKUP_INTERVAL_MS = 60 * 60 * 1000". I found no copy made before changes to its separate chat database.
- **Class:** neither, solved differently. "T3 Code only" would fit if only T3's desktop upgrades count.
- **What forced it:** Daniel's own choice, against the session's recommendation: "you're security over engineering. We're gonna do as t3code and orca here". **The code does not bear out that both apps go without a copy** (see Corrections).
- **Following the apps would be:** some copy of the data exists from before an upgrade, at least for risky changes (inferred).

### 19. Issue 7, point 7b: a returning Client sends only the last change number it saw

- **DM Bench:** "A Client that lost its connection asks for everything after the last number it saw, or gets a complete fresh copy."
- **T3 Code:** sends the number together with an identity of the history it belongs to. `docs/internals/09_connection-runtime.md:83`: "A replay cursor is a sequence number plus the `eventLogId` it came with."
- **Orca:** the same. `src/main/native-chat/agent-session-journal/replay/journal-cursor.ts:21`: "return a.epoch === b.epoch && a.sequence === b.sequence".
- **Class:** neither, solved differently.
- **What forced it:** nothing recorded. The record names only the number; it does not argue against an identity.
- **Following the apps would be:** the bookmark is a pair, so that a restored backup cannot make a Client mix two histories (inferred). The open ticket "What identifies a Session Item and what catching up may change" may already cover this; I did not count it as decided.

### 20. ADR 0005 and issue 7, point 9b: the Host records which Client sent each message and each answer

- **DM Bench:** every message and every answer to a Harness Request is stored with the Client that sent it.
- **T3 Code:** records only the kind of surface for a message, not which device. `packages/contracts/src/orchestrationV2.ts:107-112`: `OrchestrationV2CreationSource` lists "web", "mobile", "mcp", "provider", "server". The stored request at `:1613-1636` has no field for who answered.
- **Orca:** records the device for both. `src/shared/agent-session/journal/agent-journal-typed-by.ts:8-12`: "export type AgentJournalTypedBy =" ... "by: 'device'" / "deviceId: string". `agent-session-journal-types.ts:146`: "resolvedBy: string | null".
- **Class:** Orca only.
- **What forced it:** nothing recorded.
- **Following the apps would be:** they differ; both note at least where a message came from (inferred).

### 21. ADR 0005 and issue 7, point 10b: messages on the connection are only ever extended

- **DM Bench:** existing messages are never changed or removed, only added to.
- **T3 Code:** breaking changes are allowed by raising a version number that must match exactly. `packages/contracts/src/environment.ts:15`: "export const ORCHESTRATION_PROTOCOL_VERSION = 2;". `apps/server/src/ws.ts:1424-1427`: "function hasCompatibleOrchestrationProtocol(url: URL): boolean {" ... "String(ORCHESTRATION_PROTOCOL_VERSION)".
- **Orca:** breaking changes raise the version, and old Clients can be refused. `src/shared/remote-runtime/protocol/protocol-version.ts:52-53`: "// Runtime protocol ranges permit app-version drift across desktop/server/CLI/mobile. Bump for removed methods/required params," / "// changed field meaning (units/nullability), framing or auth; optional fields, new methods and ignorable events are additive."
- **Class:** neither, solved differently.
- **What forced it:** nothing recorded.
- **Following the apps would be:** additions are the normal case, and a numbered breaking change is allowed, with a refusal that says to update (inferred).

### 22. Issue 21, point 7a: a Development Copy keeps its data inside its own checkout

- **DM Bench:** a gitignored folder in the checkout; removing a worktree removes its data.
- **T3 Code:** the same for worktrees; the main checkout uses a folder in the home directory, and the desktop window's own browser profile is elsewhere. `docs/operations/00_development.md:44`: "Linked worktrees default to `<worktree>/.t3/userdata` ... Plain clones and the main checkout default to `~/.t3/dev`."
- **Orca:** outside the checkout, under Application Support. `docs/development.md:37`: "`pnpm dev` in a linked Git worktree uses its own profile, renderer port (from 15200), and CDP port (from 9333), so worktrees run side by side. The main checkout uses the shared `orca-dev` profile." `src/main/startup/configure-process.ts:236`: "app.setPath('userData', join(app.getPath('appData'), 'orca-dev'))".
- **Class:** T3 Code only (for worktrees).
- **What forced it:** nothing recorded.
- **Following the apps would be:** they differ; both give each worktree its own data, apart from the installed app's (inferred).

### 23. Issue 21, point 7c: the code of a Development Copy refuses to open the Installed Copy's data, however it was started

- **DM Bench:** a hard refusal in code.
- **T3 Code:** the start script silently drops a data folder that points at the live one; it does not refuse. `scripts/dev-runner.ts:345-346`: `const isLiveHome = resolvedBaseDir === path.join(yield* HostProcess.HomeDirectory, ".t3");` / "if (configuredBaseDir !== undefined && !isLiveHome) {". Another start command, `start:desktop`, does not count as development and would use the live folder (`apps/desktop/src/app/DesktopEnvironment.ts:154`: "const isDevelopment = Option.isSome(devServerUrl);", `DesktopStatePaths.ts:31`; inferred from those lines).
- **Orca:** an unpackaged run falls back to a development profile, but an override variable can point anywhere. `src/main/startup/configure-process.ts:230-236`: "if (overrideUserDataPath) {" ... "app.setPath('userData', join(app.getPath('appData'), 'orca-dev'))".
- **Class:** neither, solved differently.
- **What forced it:** nothing recorded. The ticket's question asks for a copy that "never touches the data of the copy he works in".
- **Following the apps would be:** a safe default folder, with no refusal (inferred).

### 24. Issue 21, point 7b: a Development Copy starts empty, and real data goes in only on request

- **DM Bench:** empty at first; a copy of Daniel's data only when he asks.
- **T3 Code:** the opposite for worktrees: the first start copies the installed app's data by itself. `scripts/dev-runner.ts:1075`: "Seed an empty worktree database from ~/.t3 on first start (read-only, via migrate-dev-db) if the source is at most 500 MiB. On by default; --no-seed or T3CODE_DEV_SEED=0 skips it."
- **Orca:** the same as DM Bench; copying is opt-in. `docs/development.md:45`: "| `pnpm dev --seed-profile[=<dir>]` or `ORCA_DEV_SEED_PROFILE=<dir or 1>` | Seed an empty profile on first launch |".
- **Class:** Orca only.
- **What forced it:** nothing recorded.
- **Following the apps would be:** they differ; both can fill a Development Copy from real data without writing to the original (inferred).

### 25. Issue 21, point 8: several Development Copies run at once, each with its own ports and data, from vertical slice 1

- **DM Bench:** every copy picks free ports and its own data by itself.
- **T3 Code:** ports and server data are separate per worktree, but the desktop window profile and its "only one instance" lock are shared by all checkouts, so a second desktop development window quits unless a variable is set by hand. `apps/desktop/src/app/DesktopUserData.ts:47`: `? { current: "t3code-dev", legacy: "T3 Code (Dev)" }`. `apps/desktop/src/app/DesktopClerk.ts:142`: "if (!(yield* electronApp.requestSingleInstanceLock({ stageLabel, execPath }))) {" (the consequence is inferred from these lines; `scripts/dev-electron.mjs:117` speaks of "Side-by-side dev windows (each with its own T3CODE_DESKTOP_USER_DATA_DIR)").
- **Orca:** automatic per worktree; two copies started from the main checkout share one profile. `docs/development.md:37` (quoted in entry 22).
- **Class:** Orca only.
- **What forced it:** nothing recorded beyond the session's recommendation: "because agents build DM Bench in Git worktrees and need to run what they built".
- **Following the apps would be:** they differ; both separate worktrees' ports and Host data (inferred).

### 26. Issue 21, point 5: each update keeps the one copy it replaces, as "DM Bench (Previous)"

- **DM Bench:** the replaced app stays in Applications; older ones are rebuilt from their commit.
- **T3 Code:** I found no kept copy of the desktop app (searched `apps/desktop/src/updates` and `docs/user/updating.md` for rollback and previous). Its background server does fall back to the previous version when a new one fails to start: `docs/internals/07_server-updates.md:52-54`: "A failed or timed-out trial stops and restores the" / "snapshot before booting the old version."
- **Orca:** I found no kept copy of the desktop app (searched `src/main/updater` and `src/main/local-builds`). Older releases stay online: `docs/site/content/docs/install.mdx:83`: "Older versions are always available on the [GitHub Releases". Its server program does keep its previous build (`src/main/managed-server/install/orcad-remote-gc.ts:39`: "no longer active or previous; keep its bytes").
- **Class:** neither, solved differently.
- **What forced it:** a sentence of `VISION.md`, line 59 (no terminal): the record's reason is that a rebuild needs an agent outside DM Bench, "and so a terminal", on the day the Installed Copy does not start. Daniel first said no, then: "I don't like it but ok I trust you."
- **Following the apps would be:** nothing kept on disk; to go back, fetch the older version again (inferred).

### 27. Issue 21, point 9: a Development Copy an agent starts stays hidden

- **DM Bench:** no visible window unless Daniel asks.
- **T3 Code:** I found no such rule (searched `AGENTS.md`, `skills/`, `apps/desktop/scripts`, `docs/operations` and `docs/internals/15_testing.md` for hidden-window and focus wording, and read `AGENTS.md`'s first 100 lines and the start of the test skill). Its agents test through a browser panel inside T3 (`.agents/skills/test-t3-app/SKILL.md:8`: "Use T3's built-in Browser panel for verification.").
- **Orca:** the same rule as DM Bench. `AGENTS.md:3`: "- Run tests and agent-launched apps with `ORCA_BACKGROUND_LAUNCH=1`. Never show, focus or activate windows on the user's desktop; use CDP screenshots of hidden renderers."
- **Class:** Orca only.
- **What forced it:** nothing recorded.
- **Following the apps would be:** they differ; no common rule (inferred).

## 3. Follows both apps

In the order of the record.

- **Issue 7, point 2c: the Host never depends on a Window.** T3 `docs/user/background-service.md:3`: "Run T3 Code as a background user service on Linux, macOS, or Windows". Orca `docs/ARCHITECTURE.md:58`: "The same runtime without Electron." Note: Orca's desktop-hosted runtime does ask its window for some things.
- **Point 3a: the Host holds everything shared.** T3 `docs/internals/01_architecture.md:10`: "**Server (`apps/server`).** Owns provider processes, terminals, Git, checkpoints, durable state,". Orca `docs/ARCHITECTURE.md:5`: the runtime "owns projects, workspaces, terminals and agents on one machine". Caveat: Orca's window still publishes its tab layout and sidebar grouping for phones (`src/main/ipc/runtime.ts:90-97`).
- **Point 3b: the chosen Model is held on the Host.** T3 `packages/contracts/src/orchestrationV2.ts:619`: "modelSelection: ModelSelection," (on the thread); a pick is saved at once (`apps/web/src/components/chat/useApplyThreadModelPick.ts:35`), except a switch to another provider account, which waits in the Client until a message is sent (`:32-34`). Orca `src/main/runtime/rpc/methods/structured-sessions/conversation/structured-agent-session-prompt-response.ts:56`: "name: 'agentSession.setOption',".
- **Point 3c: follow-up messages wait on the Host.** T3 `docs/user/composer.md:42`: "**Queue**: Holds the message on the server for the next turn." Orca `src/shared/rpc-contract/rpc-params-catalog.generated.ts:1430`: "'agentSession.queuedMessageSend': QueuedMessageActionParams,". Offline queues on phones are entry 7.
- **Point 4a: unsent text, open Session and scroll, and look stay on the device.** T3 `docs/internals/01_architecture.md:25`: "Client preferences live in the current client"; `apps/web/src/components/chat/timelineScrollAnchoring.ts:110`: "const rememberedTimelinePositions = new Map<string, RememberedTimelinePosition>();". Orca `docs/site/content/docs/mobile.mdx:96`: "Chat drafts, attachments, unsent messages, ... survive an app restart"; `:168`: "The setting is per-device". I did not find where Orca saves a chat's scroll position.
- **Point 5: shared state, not a mirrored screen.** T3 `docs/internals/01_architecture.md:25-26`: "Client preferences live in the current client; environment defaults and project overrides live on" / "their owning server." Orca `docs/site/content/docs/mobile.mdx:37`: "starting it does not move the desktop window to that workspace."
- **Point 6a: only the Host changes shared state.** T3 `docs/internals/01_architecture.md:32-34`: state "is decided as events". Orca `docs/ARCHITECTURE.md:75`: anything a Client can ask for is "An RPC method in `src/main/runtime/rpc/methods/`". Caveat as in point 3a.
- **Point 7a: changes are numbered; catch up from a position or take a fresh copy.** T3 `docs/internals/09_connection-runtime.md:85-86`: "the server answers a pair it does not hold" / "with a snapshot." Orca `journal-cursor.ts:1`: "// Cursors from replaced epochs require a fresh snapshot; partial replay would mix timelines." Note: T3 numbers changes across its whole database, not per Session (`apps/server/src/persistence/Migrations/055_OrchestrationV2.ts:21`).
- **Point 8: a repeated request is carried out once.** T3 `apps/server/src/orchestration-v2/EventSink.ts:1201`: "const reserved = yield* commandReceipts.insertIfAbsent({". Orca `src/main/native-chat/agent-session-wire/operations/structured-agent-session-turns.ts:127`: "/** Accept once per ID; existing submissions replay without redelivery because unknown cannot prove non-delivery."
- **Point 9a: the first answer wins.** T3 `apps/server/src/orchestration-v2/Orchestrator.ts:13814`: `if (runtimeRequest.status !== "pending") {`. Orca `src/main/native-chat/agent-session-journal/writing/journal-prompt-mutation.ts:62`: "'agent_session_already_resolved',".
- **Point 10a: the connection carries a version and the Host says what it supports.** T3 `docs/internals/05_remote.md:76-77`: "Clients negotiate features via advertised capabilities" / "rather than assuming version parity." Orca `protocol-version.ts:56`: "export const RUNTIME_PROTOCOL_VERSION = 3".
- **Point 12a: the Host does its own Pairing; Tailscale is only a route.** T3 `docs/internals/05_remote.md:73`: "Tailscale supplies an endpoint for normal pairing; auth remains the environment's responsibility." Orca `docs/site/content/docs/mobile.mdx:136`: "Address edits only change where this phone connects; they do **not** re-pair." Note: T3 also has a second way in, through a cloud account (T3 Connect), where a signed-in device is added without a Pairing Link (`docs/user/remote-access.md:11`). DM Bench decided no such thing.
- **Point 12b: a one-time link becomes access for one device, which can be revoked.** T3 `apps/server/src/auth/PairingGrantStore.ts:326`: "const DEFAULT_ONE_TIME_TOKEN_TTL_MINUTES = Duration.minutes(5);". Orca `src/main/runtime/rpc/server/pairing/pairing-ticket-exchange.ts:14`: "* Single-use pairing tickets." (older Orca clients keep a reusable code).
- **Point 13a: every request is checked.** T3 `docs/internals/04_environment-auth.md:36-37`: "every RPC declares" / "and checks its required scope". Orca `runtime-rpc-websocket-dispatch.ts:151`: "// Recheck device/credential revision per request so revocation refuses immediately, before socket close." (Orca's own Window is the exception, entry 10.)
- **Point 14b: in slice 1 the Host is reachable only from its own machine.** T3 `apps/desktop/src/settings/DesktopAppSettings.ts:84`: `serverExposureMode: "local-only",` (the default). Orca `src/main/startup/runtime-startup/main-process-runtime-launch.ts:72`: "// STA-2370: desktop stays loopback until pairing;".
- **Issue 21, point 1a: an installed app for work, development copies beside it.** T3 `AGENTS.md:51`: "`~/.t3/userdata` is the developer's real T3 Code database, in use while you work." Orca `docs/development.md:58`: "Plain `orca` reaches the installed app."
- **Point 1b: the installed app stays as it is until the user decides.** T3 `DesktopUpdates.ts:1658`: "yield* electronUpdater.setAutoDownload(false);". Orca `install.mdx:64`: "Check is the default for existing installs." (Orca also offers an automatic "Install" mode.)
- **Point 1c: a development copy has its own name, icon and data.** T3 `apps/desktop/scripts/electron-launcher.mjs:16`: `const APP_DISPLAY_NAME = isDevelopment ? "T3 Code (Dev)" : "T3 Code (Beta)";` with a different icon (`:22-28`). Orca `config/scripts/development/electron-bundle-cache/dev-electron-bundle-identity.mjs:7`: "export const DEV_BUNDLE_DISPLAY_NAME = 'Orca Dev'" with its own icon (`src/main/window/desktop-integration/app-icon.ts:10`).
- **Point 2a: the everyday copy is an ordinary app in Applications.** T3 `docs/user/updating.md:61`: "Open `/Applications/T3 Code (Beta).app` manually". Orca `install.mdx:25` offers a `.dmg`, the usual Mac installer. (That a user starts it by double-click is inferred.)
- **Point 4a: an update never stops the running copy by itself.** T3 `docs/user/updating.md:7`: "Preparing an update leaves the app and server running. Choose when to install it, since restarting can interrupt work." Orca `install.mdx:64`: "**Check** to check without automatic installation" (the opt-in Install mode does relaunch by itself).
- **Point 6b: an older version refuses newer data and says so.** T3 `apps/server/src/persistence/Migrations.ts:615`: "This T3 Code build does not support database migration" ... "Start the build that wrote the database or update". Orca `src/main/persistence/profile-state/startup/profile-state-startup-failure.ts:196`: "This profile was saved by a newer version of Orca. Open it with that version or a newer release. Your profile has not been changed."
- **Point 10: both copies use the Harness's own files.** T3 `apps/server/src/provider/Drivers/ClaudeHome.ts:35`: `return path.resolve(path.join(home, ".claude"));` (its development script sets no other one). Orca `src/main/claude/claude-cli-conversations.ts:18`: "join(homedir(), '.claude')," (Orca can also use separate account homes).

## 4. No decision to compare

- Issue 21, point 11 (Git hooks in a worktree): it is about how agents work on this repo, not about DM Bench.
- Issue 21, point 12 (two rules for `AGENTS.md`): rules for agents working on this repo, not about DM Bench.

## 5. Corrections

### 5.1 Issue 4, the correction that was waiting

The sentence: "Orca hosts the logic inside the desktop app; the window shares the process and method dispatcher but also has many private IPC channels."

What the code and the note show:

- The window does not share the process. `docs/ARCHITECTURE.md:34-35` draws "renderer --- preload" / "preload -- Electron IPC --> main": the window's page is a separate process that sends messages to the main one.
- It does share the dispatcher (the part that runs a named method). `src/main/ipc/runtime.ts:143` builds "new RpcDispatcher({" and `:151-152` answers the window's "'runtime:call'" with it.
- Orca also built a Host that runs without the desktop toolkit. `docs/ARCHITECTURE.md:5`: "The desktop app hosts a runtime, and so does the headless server (`orcad`). Windows, the CLI, phones and other computers are clients of it." `:54`: "By default it also hosts the runtime." `:55`: an opt-in switch "moves the whole desktop runtime" into a child process. `:58`: "The same runtime without Electron. `orca serve` runs it by default, except in the packaged macOS app, which normally stays on Electron; Orca also installs it on SSH hosts and in WSL distros."
- The private channels are real (entry 6).

Corrected sentence: "Orca hosts the logic in the desktop app's main process by default. Its window is a separate process that reaches the same method dispatcher over Electron's message channel and also has many private channels. The same logic also runs without a window as a server program, `orcad`."

### 5.2 ADR 0005, ADR 0008, ADR 0014

- ADR 0005: "Orca keeps the host logic inside its desktop app and gives the window channels of its own" is incomplete in the same way (5.1). Its "called directly by the window, as Orca does" is not right: the window sends IPC messages, it does not call directly. The bug it cites was fixed; the note says in the next line, `mobile/terminal-output-streaming-findings.md:23`: "Fix: `src/main/ipc/pty.ts` now forwards `provider.onData` into `runtime.onPtyData`".
- ADR 0008: "Effect RPC already ships streaming answers, reconnecting, noticing a dead connection ... T3 Code's connection is built the same way." T3 switches the library's reconnecting and pinging off and wrote its own. `packages/client-runtime/src/rpc/session.ts:617-618`: "retryTransientErrors: false," / "retryPolicy: Schedule.recurs(0),"; `:614`: "// Owned by withIdleOnlyClientPings". `docs/internals/09_connection-runtime.md:9-10`: "The supervisor ... is the sole owner of transport retries."
- ADR 0014: both quotations are in the files at the lines given. No correction.

### 5.3 Issue 7, the facts table

- "Window closed: Closing the last window stops the local server (`docs/user/remote-access.md:9`)". The manual says so, but the code quits on the last window only off macOS: `apps/desktop/src/app/DesktopLifecycle.ts:328` (entry 12).
- "On the device: ... queued messages on the server" and, for Orca, "queued follow-ups on the Host": both phone apps also queue messages on the phone while the Host is unreachable (entry 7).
- "Repeated requests: 'Reconnection never auto-replays mutations'". The sentence goes on: "retry and idempotency belong to each operation" (`09_connection-runtime.md:99-100`). T3 also saves a receipt per command (`EventSink.ts:1201`).
- "Catching up: Orca: Position in a journal, full reload on mismatch". The position is a pair, history identity plus number (entry 19).
- "Versions: 'Clients negotiate features via advertised capabilities rather than assuming version parity.'" True for features. For the connection itself T3 demands an exact protocol number (`apps/server/src/ws.ts:1424-1427`).
- "Pairing: Code valid 10 minutes for a phone, device token until revoked". Incomplete: the same manual line says one hour for computers, and that older or headless setups "can have different lifetimes; do not assume every code is single-use" (`mobile.mdx:67`).
- "Second answer: ... no device recorded that I found": holds for T3. Orca also records the sender of each message, not only of answers (entry 20).

### 5.4 Issue 21

- Point 6, Daniel's words "We're gonna do as t3code and orca here", recorded as the reason for making no copy before a format change. The ticket says "What the two apps do is in the facts below", but its facts say nothing about copying data. The code shows Orca keeps copies, and T3 copies for background-service updates and for its version 2 change (entry 18).
- "T3 Code keeps a development build apart from the installed app." True, but incomplete: a worktree's first start copies the installed app's data (`scripts/dev-runner.ts:1075`), and desktop development windows of all checkouts share one profile (entry 25).
- "Orca does the same." Not quite: Orca's data sits outside the checkout and starts empty (entries 22 and 24).
- "T3 Code switches automatic download and install on quit off". The flags are off, yet on always-on machines T3 downloads ahead by its own logic: `docs/user/updating.md:7`: "download updates for their current track in advance." Installing still waits for the user.
- "Neither keeps the replaced copy on disk, and neither documents a way back for the desktop app". No kept desktop copy: I agree. A way back is partly documented: Orca `install.mdx:83` points to older releases; T3 `docs/user/updating.md:18-20` describes switching track, including the case of an older release for services. Both keep a previous version of their server program (entry 26).
- "What an older Orca does when it is started on newer data was not read." It refuses and says so (`profile-state-startup-failure.ts:196`, and `agent-session-journal/database/journal-domain-migrations.ts:19`: "throw new Error('journal domain schema is newer than this writer')").

## 6. Not read, not found, unsure

**Not read.** Neither app's relay or cloud code in detail; SSH and WSL paths; the phone apps' screens; Orca's opt-in mode that moves the runtime into a child process; what the update library (electron-updater) itself does on macOS; T3's and Orca's installer scripts. Of the earlier research file on T3 Code and Orca I read only the headings. Of the tickets I read issues 7 and 21 in full and the answer of issue 4; no others.

**Absences I could not make firm** (a search found nothing; that is not proof):

- No kept copy of the replaced desktop app in either (entry 26).
- No copy before ordinary database upgrades in T3's desktop app, and none before changes to Orca's chat database (entry 18).
- No rule in T3 that keeps an agent's development window hidden (entry 27).
- No record of who answered a request in T3 (entry 20).
- No method for Projects or Sessions in T3's local desktop channel (entry 6): I read the list of methods, not each handler behind them.

**One claim not settled.** Issue 7 says "49 files under `src/main/ipc/` register window-only handlers". My counts at this commit: 63 non-test files mention `ipcMain.handle` or `ipcMain.on`, 46 call `ipcMain.handle(` directly, and some of these serve the shared dispatcher. The number depends on the method, so I did not list it as a correction.

**Judgement calls:**

- Entry 8 (showing a message early): `both` if the recorded sentence was not meant to forbid it.
- Entry 11 (local build): "Orca only" if Orca's optional local-build switch counts.
- Entry 12 (closing the window): `both` if only macOS is meant.
- Entry 18 (copy before format change): "T3 Code only" if only T3's desktop upgrades count.
- Entry 19 (bare number) and point 7a: I split them so the missing history identity is visible. As one entry it would be `both` in outline.
- Point 12a: `both` although T3 also has account-based access.
- Point 6a and 3a: `both` although Orca's window still owns its tab layout.
- Points 11 and 12 of issue 21: classed "no decision to compare". If they should be compared: point 11 would be "T3 Code only" (T3 has the same hook setup, `package.json:6` "vp config --no-agent", and installs in each new worktree, `t3.json` with `scripts/setup-worktree.ts`; Orca uses another tool, `package.json:45` "husky"). Point 12 would be "T3 Code only" (`AGENTS.md:50-51` has both rules; Orca's `AGENTS.md` has a different one about windows).
