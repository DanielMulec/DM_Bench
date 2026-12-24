# How T3 Code and Orca split host and clients, drive harnesses and store sessions

Research for ticket #4.

## Short answer

1. Both run the Harnesses and keep the Session record (SQLite) on the Host; phones, browsers and other computers are Remotes of it.
2. T3 Code runs a separate server, and its desktop window uses the same RPC protocol as the phone. Orca runs its host logic inside the desktop app; the window shares the process and the method dispatcher but also has many private IPC channels.
3. Both drive Claude Code (Agent SDK), Codex (`app-server`), Pi (`--mode rpc`) and Antigravity (`agy acp`) without a terminal. Each translates them into one event model, with declared capabilities and an escape hatch for what does not fit.
4. Orca also runs any command-line agent in a real terminal, and its chat view over such a terminal still reads the screen and the Harness's transcript files. T3 Code's conversation needs no terminal.
5. Neither converts one Harness's transcript into another's. A Harness switch starts a new Harness conversation and hands it a budgeted text excerpt of the app's own record.
6. Both are TypeScript, Electron, React and React Native. T3 Code separates modules as workspace packages; Orca as folders with registries.

## Sources and how to read this file

All file citations are to two shallow clones, read on 2026-12-24 and not altered. Paths start with `t3code/` or `orca/`, and `:12-20` means lines 12 to 20.

| Clone | Commit | Commit date |
|---|---|---|
| `t3code` (`pingdotgg/t3code`) | `fa1b6d7fcf09d70078c60f68d6860765f3045faf` | 2026-12-24T01:56:54-08:00 |
| `orca` (`stablyai/orca`) | `bcf5e20a769d983f8f407b3952423469fe700707` | 2026-12-24T01:58:34-08:00 |

Words used here: **Harness**, **Model**, **Session**, **Project**, **Host** and **Remote** are used as in `GLOSSARY.md`. Both apps say "provider" or "agent" for a Harness. T3 Code says "environment" for one server on a Host, "thread" for a Session, and "provider session" or "native thread" for the Harness's own conversation. Orca says "runtime" for its host process logic, "chat" or "agent session" for a Session, and "provider handle" for the reference to the Harness's own conversation. A **PTY** (pseudo-terminal) is the operating-system object that makes a program believe it is talking to a terminal. An **adapter** is the code that translates one Harness's protocol into the app's own model. **RPC** (remote procedure call) is calling a named method on the other side of a connection.

A statement with a file citation is what that source says or what that code does. **"(inference)"** marks my own reading where no source says it outright, and "trade-off" paragraphs are my reading throughout. Within a row or paragraph about one file, a bare file name or `:line` refers to the file cited just before it. Neither app was built or run, and no Harness was run.

## Processes

### T3 Code

| Part | What it is | State it holds |
|---|---|---|
| Server (`t3code/apps/server`) | A Node program that owns Harness processes, terminals, Git, checkpoints, the database and project files (`t3code/docs/internals/01_architecture.md:10-11`) | All durable state, in SQLite (`~/.t3/userdata/statev2.sqlite`, `t3code/apps/server/src/config.ts:157-162`) |
| Desktop app (`apps/desktop`) | Electron 44 shell around the web app. It starts the server as a child process: its own executable with `ELECTRON_RUN_AS_NODE=1`, configuration passed on file descriptor 3 (`t3code/apps/desktop/src/backend/DesktopBackendConfiguration.ts:574-593`) | Client preferences only |
| Web app (`apps/web`) | React. Served by the server itself, and also hosted at `app.t3.codes`, which connects straight to each Host without proxying (`t3code/docs/internals/05_remote.md:48-53`) | Connection list, cache, drafts |
| Phone app (`apps/mobile`, and `apps/mobile-nitro`) | React Native, plus a second client on Nitro UI meant to replace it (`t3code/docs/internals/18_client-parity.md:5-12`) | Cache, drafts, offline message queue (`t3code/docs/user/composer.md:56`) |
| Background service | The same server installed as a user service (launchd, systemd, Task Scheduler) (`t3code/docs/user/background-service.md`) | Same database |

**Is the desktop window a client of the same host process the phone talks to? Yes.** The architecture document states that web, desktop and mobile control the environment over authenticated RPC, and that "the desktop app bundles a server, but its renderer follows the same boundary" (`t3code/docs/internals/01_architecture.md:3-6`). The renderer gets the local server's address through the Electron bridge (`getLocalEnvironmentBootstraps`, `t3code/apps/web/src/environments/primary/target.ts:91`) and then uses the same connection code as every other client. Electron's own message channel (IPC) is used for things only the local machine has: window, updates, SSH setup, preview webview, native speech (`t3code/apps/desktop/src/ipc/methods/`).

Cost visible in the documents: closing the desktop app's last window stops its server, so unattended Remote access needs the separate background service (`t3code/docs/user/remote-access.md:9`). The desktop app can also run with no local server and act only as a Remote (`t3code/docs/user/remote-access.md:151-153`).

### Orca

Orca's architecture document puts it in one sentence: the **runtime** owns Projects, workspaces, terminals and agents on one machine and answers one RPC protocol; the desktop app hosts a runtime, and so does a headless server; windows, the command line, phones and other computers are its clients (`orca/docs/ARCHITECTURE.md:5`).

| Part | What it is | State it holds |
|---|---|---|
| Electron main process | Windows and operating-system integration; by default also hosts the runtime (`orca/docs/ARCHITECTURE.md:54`) | Session records and chat history, in SQLite in the profile folder (see Sessions) |
| Terminal daemon | A detached process holding terminal sessions, scrollback and screen state so they survive an app restart (`:56`). It can also keep a structured chat's Harness process running across a restart, which the app reattaches to (`orca/src/main/claude/relay/claude-kept-agent-connection.ts:94-99`; `orca/src/main/provider-relay/app-provider-relays.ts:105-109`) | Live terminals and Harness processes |
| `orca-terminal-host` | A small Rust program that owns the PTYs and nothing else (`:57`; `orca/native/orca-terminal-host/README.md:1-3`) | PTY handles |
| `orcad` | The same runtime without Electron, for servers, SSH hosts and Linux-on-Windows (WSL) (`orca/docs/ARCHITECTURE.md:58`) | Its own records on its own machine |
| Renderer | The React window. The web client is the same interface with the window's bridge object (`window.api`) rewritten on top of the network connection (`:60`) | Interface state, including the tab and pane layout |
| Phone app (`mobile/`) | React Native (`:62`) | Cache, drafts, queued sends (`orca/docs/site/content/docs/mobile.mdx:96`) |
| Cloud (`cloud/`) | Relay that passes frames between a phone and a Host, plus a push-notification gateway (`orca/docs/ARCHITECTURE.md:63`, `orca/cloud/README.md:3-7`) | No Session record |

An opt-in switch moves the whole desktop runtime out of the main process into a supervised child process (`orca/docs/ARCHITECTURE.md:55`).

**Is the desktop window a client of the same host process the phone talks to? The same process, yes. A pure client of the same protocol, no.** The phone connects to a WebSocket server that the runtime opens inside the desktop app; it listens on the local machine only until a device is paired (`orca/src/main/startup/runtime-startup/main-process-runtime-launch.ts:67-73`). The window reaches the runtime over Electron IPC in three different ways:

1. A generic `runtime:call` channel that runs the same method dispatcher the network uses (`orca/src/main/ipc/runtime.ts:143-199`).
2. Many window-only channels beside it. For example, Git status for a local folder goes through `window.api.git.status`, while the same request for a remote runtime goes through the `git.status` RPC method (`orca/src/renderer/src/runtime/source-control/git/runtime-git-status-client.ts:48-76`). 46 files under `orca/src/main/ipc/` call `ipcMain.handle` to register such handlers.
3. Terminal bytes on their own `pty:data` channel; a phone joins the same path only at the RPC layer (`orca/docs/ARCHITECTURE.md:91-104`).

Some state also flows the other way. The window publishes its tab and pane layout up to the runtime, and that publication is what phones are shown (`runtime:syncWindowGraph`, `orca/src/main/ipc/runtime.ts:67-118`; `orca/src/shared/remote-runtime/session-graph/runtime-session-contracts.ts:184-203`). Comments about "main-owned panes" and "layout-owner" windows show this ownership is being moved into the host part way (inference).

One cost of the second path is recorded: a phone saw no terminal output because terminals run by the daemon forwarded their bytes to the desktop window but not into the runtime that feeds phones (`orca/mobile/terminal-output-streaming-findings.md`, "Root cause found").

### Side by side

| Question | T3 Code | Orca |
|---|---|---|
| Host process | A separate Node server, started by the desktop app or as a service | The runtime inside Electron's main process, or `orcad` headless |
| Window and phone use one protocol | Yes; IPC only for machine-local features | No; shared dispatcher plus many window-only IPC channels |
| Desktop app closed | Its server stops unless the background service is installed (`remote-access.md:9`) | Remotes lose the direct connection (`mobile.mdx:63`); terminals and kept Harness processes can live on in the daemon (inference for an ordinary quit) |
| Headless | Same server program | A second build of the runtime (`orcad`), kept Electron-free by a CI check |
| Interface-only state on the Host | Project files, Sessions, settings | Also the window's tab layout |

Trade-off visible: T3 Code paid for a separate process from the start and gets one client path. Orca began with the desktop window and the logic in one app (inference from the shape of the code) and now carries two paths, a layout that lives partly in the window, and a CI ratchet to keep the runtime free of Electron (`orca/config/scripts/static-analysis/process-boundaries/check-runtime-electron-ratchet.mjs:1-3`).

## Connection

### T3 Code

**Protocol.** One HTTP server with a WebSocket endpoint. The WebSocket carries Effect RPC (the RPC library of the Effect TypeScript framework) with JSON serialisation (`t3code/apps/server/src/ws.ts:5261`). Methods and their data shapes are declared once in `packages/contracts`, the typed boundary between clients and servers that are released independently (`t3code/docs/internals/01_architecture.md:16-18`); `packages/contracts/src/rpc.ts` contains 283 `Rpc.make(` calls. Attachment bytes travel on separate HTTP requests (`t3code/docs/internals/09_connection-runtime.md:96-98`).

**Keeping several clients in step.**

- Clients send commands. The server's orchestrator serialises them and decides events without doing I/O. Events, the current-state tables, command receipts and an "outbox" of side effects are committed in one database transaction, then subscribers are told (`t3code/docs/internals/01_architecture.md:30-44`). A command acknowledgement means the intent was saved, not that the Harness did anything yet.
- A client holds two kinds of live subscription: one for the "shell" (the list of Projects and threads) and one per open thread (`orchestration.subscribeShell` and `subscribeThread`, `t3code/packages/contracts/src/orchestrationV2.ts:4540-4541`).
- A client subscribes to a thread. It resumes from a sequence number plus the identifier of the event log, so a database restored from backup cannot silently reuse numbers (`t3code/docs/internals/09_connection-runtime.md:83-86`). If replaying would be too large, the server sends a snapshot instead (`decideThreadResume`, `t3code/apps/server/src/orchestration-v2/ThreadStream.ts:128-147`).
- Answering a permission request or question is a command; a second answer is rejected because the request is no longer `pending` (`t3code/apps/server/src/orchestration-v2/Orchestrator.ts:13814-13819`).
- Reconnection never replays a change the client tried to make; each operation owns its own retry and de-duplication (`t3code/docs/internals/09_connection-runtime.md:99-100`).
- Unsent drafts stay on the client; I found no RPC that syncs them (no `draft` in `packages/contracts/src/rpc.ts`). Which thread is open on screen is also per client (inference from the same boundary).
- Subscribing has a side effect: the server counts subscribers as viewers and keeps that thread's Harness process loaded (`t3code/docs/internals/09_connection-runtime.md:87-89`).

**Remote access and pairing.** All routes reach the same server; they only change the path (`t3code/docs/internals/05_remote.md:3-5`).

| Route | How it works |
|---|---|
| LAN or private network | Network access is switched on, then a one-time pairing link or QR code (`t3code/docs/user/remote-access.md:41-46`). Plain HTTP on a LAN (`t3code/docs/user/background-service.md`, "Local network access") |
| Tailscale | Ordinary pairing over the tailnet address; the server can run `tailscale serve` for HTTPS (`t3code/packages/tailscale/src/tailscale.ts:488`). Tailscale only supplies an address; authentication stays with the server (`t3code/docs/internals/05_remote.md:73-74`) |
| SSH | The desktop app downloads the runtime to the remote machine, starts or reuses a server and forwards the port (`t3code/docs/user/remote-access.md:69-76`) |
| T3 Connect | The vendor's cloud: Clerk for accounts, a relay for linking, and a Cloudflare tunnel per Host. HTTP and WebSocket traffic goes through the tunnel; the relay itself is not in the data path (`t3code/docs/internals/06_t3-connect.md:3-5`). The relay is a "trusted broker" (`:16-26`, `:68-74`) |

Credentials: a one-time pairing token lives 5 minutes (`t3code/apps/server/src/auth/PairingGrantStore.ts:326`), a session 30 days and renews while used (`t3code/apps/server/src/auth/SessionStore.ts:496`, `t3code/docs/user/remote-access.md:46`), and a WebSocket ticket 5 minutes so that long-lived tokens never appear in URLs (`SessionStore.ts:497`, `t3code/docs/internals/04_environment-auth.md:34-37`). Every RPC method is mapped to a required permission scope, enforced by the type checker (`t3code/apps/server/src/auth/RpcAuthorization.ts:278`). There are 17 grantable scopes plus one retired one (`t3code/packages/contracts/src/auth.ts:31-82`). DPoP (a way of binding a token to a key the client holds) is supported (`04_environment-auth.md:29-33`).

One documented fact bears on organisations: the permissions that run agents or terminals "already grant OS-user execution", so withholding the management permissions from a paired device "would not be a real boundary" (`t3code/docs/internals/04_environment-auth.md:18-21`).

**Cost visible.** Remote support is why the connection code has one retry owner, route ranking, probing after sleep, partial snapshots and replay limits (`t3code/docs/internals/09_connection-runtime.md` throughout). The agents file lists "data sent over websockets" as a recurring performance regression (`t3code/AGENTS.md`, "Performance without compromise").

### Orca

**Protocol.** Orca has its own request-and-reply protocol: a method name, parameters checked against schemas in `orca/src/shared/rpc-contract/`, plus subscriptions and binary channels. It runs over a Unix socket or named pipe (command line), a WebSocket (phones and other computers), a relay link, and Electron IPC (the window) (`orca/src/main/runtime/rpc/transports/`; `orca/docs/ARCHITECTURE.md:87-105`). The generated method catalogue has about 1,370 entries (`orca/src/shared/rpc-contract/rpc-params-catalog.generated.ts:1311-2690`). Client and Host versions may differ: there is a protocol version with a minimum, and a list of named capabilities the Host advertises (`orca/src/shared/remote-runtime/protocol/protocol-version.ts:50-58` and the capability list after it).

**Keeping several clients in step.**

- Each Session has a **journal** on the Host, its ordered history. A client subscribes with a cursor made of an *epoch* (which copy of the journal) and a sequence number (`orca/src/shared/agent-session/journal/agent-session-journal-identity.ts:4-8`). Any reason the cursor cannot be honoured (epoch changed, cursor ahead or compacted, gap, unreadable schema) forces a full reload of the snapshot (`agent-session-journal-types.ts:480-486`).
- Every change a client sends carries its own operation id, the **fence** it expects (a counter that rises each time a different process takes over the conversation) and a hash of the payload (`orca/src/shared/rpc-contract/structured-agent-session/structured-agent-session-mutation-envelope.ts`). The Host can so reject stale or repeated changes.
- An approval or question is resolved by compare-and-set, "so competing clients cannot invoke the provider callback twice", and records which client answered (`agent-session-journal-types.ts:135-158`).
- Follow-up messages queued while the Harness works live on the Host, with edit leases so two clients do not edit one at once (`journal_queue_cards`, `journal_edit_leases` in `orca/src/main/native-chat/agent-session-journal/database/journal-domain-schema-001.ts:257-281`).
- Terminals have a problem chats do not: one screen size. The runtime tracks which side is the **driver** of a terminal (`idle`, `desktop` or one `mobile` client) (`orca/src/shared/remote-runtime/session-graph/runtime-session-contracts.ts:37-40`).
- Drafts stay on each client; I found no method that syncs them (inference from the method catalogue).

**Remote access and pairing.**

| Route | How it works |
|---|---|
| LAN, Tailscale or other private network | A pairing link or QR code carrying the address; default port 6768. The documented recommendation is the desktop app on both computers over Tailscale (`orca/docs/site/content/docs/remote-servers.mdx:54-65`). I found no use of `tailscale serve` in `orca/src/`; Orca only uses the Tailscale address |
| Orca Relay (vendor cloud) | Host and phone each open an outbound WebSocket to a relay cell, which splices the two (`orca/cloud/README.md:3-7`). Needs an Orca sign-in (`orca/docs/site/content/docs/mobile.mdx:58`) |
| SSH and WSL | The desktop app installs `orcad` on the other machine and connects through a tunnel (`orca/docs/ARCHITECTURE.md:36-44,58`) |
| Browser | The same interface served over a pairing link (`:60`) |

Traffic between a paired device and the Host is end-to-end encrypted on top of the connection, with the same handshake whether it goes directly or through the relay (`orca/src/shared/remote-runtime/control/remote-runtime-authenticated-channel.ts:5-7`; NaCl box with an AES-256-GCM option, `e2ee/node/e2ee-crypto.ts`, `e2ee/paired-e2ee-v2-client-session.ts:59`). I did not read the relay server to confirm what it can see.

Pairing offers expire after 10 minutes for a phone and one hour for a computer (`orca/src/main/runtime/rpc/server/pairing/pairing-offer-expiry.ts:14-15`), and with current versions stop working once the device has saved its own sign-in (`orca/docs/site/content/docs/mobile.mdx:59`). Each paired device then has its own revocable token (`remote-servers.mdx:127`) until revoked (`mobile.mdx:67`). `orca serve` refuses public internet addresses unless told otherwise (`remote-servers.mdx:183-189`).

**Permissions.** A device is paired as `mobile` or `runtime` (another computer) (`runtime-session-contracts.ts:35`). Phones may call only the methods in an allowlist, which is the same table that routes them (`orca/src/main/runtime/rpc/server/runtime-rpc-mobile-method-routing.ts:12-14`). Every method also declares one of eight permission tiers, from `workspace` (which "equals running commands as this host's user") to `host-admin` and `pairing-admin` (`orca/src/main/runtime/rpc/callers/rpc-method-permission.ts:1-36`). The user documentation says pairing "is not an enterprise read-only or per-repository sandbox" (`mobile.mdx:71`).

**The phone runs code the Host sends.** The paired desktop can deliver the phone's web interface and JavaScript itself, without an app-store update; the documentation says this makes the desktop part of the phone's trust boundary (`mobile.mdx:73`).

**Cost visible.** A reported case of an Android-over-Tailscale session that looked connected but ignored input had three causes in the phone's connection code: a reconnect loop that gave up for good after 12 attempts, a half-open socket found only after about 28 seconds, and screens holding a closed client (`orca/mobile/issue-5049-unresponsive-session-findings.md`).

### Side by side

| Question | T3 Code | Orca |
|---|---|---|
| Declared methods | 283 | about 1,370 |
| Resume after a drop | Sequence number plus event-log id; replay or snapshot | Epoch plus sequence; reload on any mismatch |
| Stale change protection | Command receipts, server-side serialisation | Fence plus operation id on each change |
| Vendor cloud path | Cloudflare tunnel per Host; relay not in the data path | Own relay in the data path, with end-to-end encryption |
| Tailscale | Address, optionally `tailscale serve` for HTTPS | Address only |
| Pairing offer | 5 minutes, one use | 10 or 60 minutes; with current versions it also stops working once the device saves its own sign-in (`mobile.mdx:59`) |
| Device limits | Scopes per device | Device kind, phone allowlist, permission tiers |
| Multiple users | Not modelled: one owner, several devices (inference) | Not studied; the code has "teammate" views (`orca/src/main/ipc/runtime.ts:149`) |

Trade-off visible in both: any client allowed to run an agent can already run commands as the Host's user, and both say so in writing. Finer device permissions therefore limit mistakes and narrow clients, not a determined holder of a full grant.

## Harnesses

### T3 Code

**How each Harness is driven.**

| Harness | Route | Evidence |
|---|---|---|
| Claude Code | `@anthropic-ai/claude-agent-sdk` (0.3.326) `query()`, pointed at the user's `claude` binary, with `includePartialMessages`, a `canUseTool` callback, `resume`/`resumeSessionAt`, and the `claude_code` system prompt preset plus appended T3 text | `t3code/apps/server/package.json`; `t3code/apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:2975-3090` |
| Codex | `codex app-server` child process, through the repo's own client package `effect-codex-app-server` | `t3code/apps/server/src/provider/codexLaunchArgs.ts:27` |
| Antigravity | Google's `agy acp` mode, spoken with the Agent Client Protocol (ACP, an open JSON-RPC protocol between editors and agents), with a T3-owned profile directory and sign-in. A compatible `agy` on `PATH` is used if present, else T3 installs a managed copy | `t3code/apps/server/src/provider/antigravityAuthSupport.ts:798-815`; `t3code/docs/user/providers-antigravity.md:3-18` |
| Pi | `pi --mode rpc` child process, plus a T3 extension loaded with `--extension` | `t3code/packages/provider-pi/src/server/mcpInjection.ts:279-300` |
| Others | OpenCode, Cursor, Kiro, Muse, fx, and a generic ACP Registry driver. Copilot, Devin, Droid and Kimi are reached through the ACP driver, which has a small file for each | `t3code/apps/server/src/provider/builtInDrivers.ts:31-42`; `t3code/packages/provider-acp-registry/src/server/` |

No Harness is driven by reading a terminal screen.

**The interface an adapter implements.** Two layers:

1. A *driver* per Harness kind: configuration schema, default configuration, `create` (one configured *instance*, so two accounts of one Harness can coexist), optional usage reader (`t3code/packages/provider-core/src/server/driver.ts:144-155`).
2. An *adapter* with `getCapabilities`, `planSelectionTransition` and `openSession` (`t3code/packages/provider-core/src/server/ProviderAdapter.ts:1126-1171`). The opened session runtime has an event stream and these operations (`:892-1118`):

| Required | Optional (declared only if the Harness can) |
|---|---|
| `ensureThread`, `resumeThread`, `startTurn`, `steerTurn`, `interruptTurn`, `respondToRuntimeRequest`, `readThreadSnapshot`, `rollbackThread`, `forkThread` | `injectHistory`, `resumeTurn`, `compactThread`, prepared background compaction, `applyModelSelection`, `applyThreadTitle`, `stopTask`, `stopSubagent`, `unloadThread`, MCP sign-in, MCP apps, `uploadFeedback`, several background-work probes |

The file is 1,171 lines and has 21 typed error classes.

**The shared event model.** An adapter emits 17 event kinds (`ProviderAdapter.ts:155-325`): session, thread and turn updates, `turn_item.updated`, streamed `command_output.delta`, `runtime_request.updated` (approval or question), `plan.updated`, `subagent.updated`, background-work events and `turn.terminal`. What the interface renders is a list of *turn items* with 27 types, such as `assistant_message`, `reasoning`, `command_execution`, `file_change`, `approval_request`, `user_input_request`, `todo_list`, `proposed_plan`, `subagent`, `compaction`, `handoff` and `error` (`t3code/packages/contracts/src/orchestrationV2.ts:2246-2505`).

**How it stays the same across Harnesses.** A capability record with 11 groups of flags and values (sessions, threads, turns, streaming, tools, approvals, planning, subagents, context, checkpointing, identity) plus runtime-policy enforcement (`orchestrationV2.ts:375-521`). The rule is that orchestration and clients read capabilities and never Harness names (`t3code/docs/internals/03_providers.md:3-5`), that a permission mode the Harness does not enforce is not faked (`:47-50`), and that missing features degrade, for example fork becomes a text handoff (`:44-46`).

On permissions the code goes further than that rule suggests. Each adapter declares one of two enforcement levels, `native` or `client-boundary` (`orchestrationV2.ts:491-495`). The ACP adapter and the Pi adapter declare `client-boundary` (`t3code/packages/provider-acp/src/server/capabilities.ts:95`, `t3code/packages/provider-pi/src/server/capabilities.ts:4`). For ACP Registry agents T3 itself answers the agent's approval requests according to the thread's permission mode (`t3code/docs/user/providers-acp.md:35-41`; `t3code/packages/provider-acp/src/server/clientPolicy.ts:257-308`). For Pi, a T3 extension loaded into Pi intercepts each tool call and asks (`t3code/packages/provider-pi/src/server/mcpExtension.ts:622`; `t3code/docs/user/providers-pi.md:22-28`).

**What falls outside it.**

- Any tool without its own type becomes `dynamic_tool`, with `input` and `output` typed as unknown (`orchestrationV2.ts:2491-2503`).
- A thread snapshot may carry an untyped `providerPayload` (`ProviderAdapter.ts:751-758`).
- Newer item types a client does not know are dropped by the decoder (`orchestrationV2.ts:2510-2535`).
- Harness-specific quirks live inside adapters. The documented traps (lazy option advertisement, early Stop, work outliving a turn) are listed at `03_providers.md:97-117`.
- ACP agents that deviate from the specification get no workaround: that is the stated rule (`03_providers.md:14-21`). The ACP Registry package does hold small per-agent files (`copilotAcp.ts`, `kimiAcp.ts`, `devinAcp.ts` and others, 53 to 264 lines each, in `t3code/packages/provider-acp-registry/src/server/`).

**Tools in the other direction.** T3 injects its own authenticated MCP server (MCP, Model Context Protocol, is how a Harness is given extra tools) into each thread (`03_providers.md:75-76`). Through it an agent can delegate to another Harness or Model, read and message other threads, and schedule tasks (`t3code/apps/server/src/mcp/toolkits/orchestrator/tools.ts:86-391`). The same endpoint is open to outside agents with OAuth (`t3code/docs/user/outside-agents.md`).

**Rendering without a terminal.** Adapters turn Harness messages into the turn items above, and the clients draw those as their own components. One piece of terminal emulation remains: command output is text that may hold colour codes and cursor movements, so a shared function keeps the last 64 lines cursor-addressable and turns colour codes into styled spans (`t3code/packages/shared/src/terminalOutput.ts:10-15,47-50`, used by `t3code/apps/web/src/components/chat/CommandOutputPanel.tsx:3`).

**Terminal dependence and `node-pty`.** `node-pty` (a library that runs a program in a pseudo-terminal) is imported by T3's built-in terminal only (`t3code/apps/server/src/terminal/NodePtyAdapter.ts:42`, wired at `t3code/apps/server/src/server.ts:325`); the desktop app also loads it in a check for Windows Subsystem for Linux (`t3code/apps/desktop/src/wsl/DesktopWslEnvironment.ts:500-525`). The terminal is a user feature (`t3code/docs/user/terminal.md`), also runs project setup scripts, parsing shell output for a marker (`t3code/apps/server/src/project/ProjectSetupScriptRunner.ts:296-345`), and is the fallback for signing in to a Harness ("Do it in a terminal instead", `t3code/docs/user/providers-claude.md:12`). Conversation rendering does not use it.

Separately, ACP lets an agent ask the client to run a command for it (`terminal/create`). Among the ACP Registry agents T3 offers this to Devin only, and runs the command as an ordinary child process with captured output, not in a pseudo-terminal (`t3code/packages/provider-acp/src/server/clientTerminals.ts:10-11,160-170`; `t3code/packages/provider-acp-registry/src/server/adapter.ts:433-441`).

**Cost visible.** Line counts at this commit, comments included: Claude adapter 19,302, Codex adapter 11,881, shared ACP adapter 13,643, Pi adapter (`packages/provider-pi/src/server/adapter.ts`) 5,797, orchestrator 21,587. The current orchestration ("V2") replaced an earlier one in pull request [#2829](https://github.com/pingdotgg/t3code/pull/2829) (opened 2026-05-27, merged 2026-10-02, +380,729 / −203,651 lines in 1,912 files, fetched 2026-12-24), whose description lists many issues it closes, including identity of messages, queue ownership and delegated children. Adapter behaviour is tested with replay fixtures recorded from the real Harness (`03_providers.md:89-95`).

### Orca

Orca shows a Harness in three ways, and the difference matters for DM Bench:

| Surface | What runs | Where the messages on screen come from |
|---|---|---|
| **Terminal** | The Harness's own terminal interface in a PTY. "Any CLI agent" works (`orca/docs/site/content/docs/agents/supported.mdx:8`) | The terminal itself, drawn by a terminal emulator |
| **Terminal-backed chat** | The same running terminal program | The Harness's transcript files on disk, decoded per Harness (`orca/src/main/native-chat/transcript-decoding/`); input is pasted into the PTY |
| **Structured chat** | The Harness driven through a programmatic protocol, no terminal | Orca's own journal |

The documentation disagrees with itself about the default: one page says agents open in their terminal interface by default (`orca/docs/site/content/docs/migrate-from-conductor.mdx:128`), another that Chat is preselected at first-run setup while existing users keep their choice (`orca/docs/site/content/docs/agents/native-chat.mdx:16-20`). The phone defaults to the terminal (`orca/docs/site/content/docs/mobile.mdx:86`).

**How each Harness is driven in structured chat.**

| Harness | Route | Evidence |
|---|---|---|
| Claude Code | `@anthropic-ai/claude-agent-sdk` (0.3.346), with the user's `claude` or a copy Orca installs | `orca/package.json:248`; `orca/src/main/claude/`; `orca/src/main/runtime/agent-session/installation/structured-agent-runtime-metadata.ts` (`cliChatProgram`) |
| Codex | `codex app-server` child process, which several chats may share | `orca/src/main/codex/structured/launch/codex-structured-launch-resolution.ts:291`; `orca/src/main/codex/app-server/shared-servers/` |
| Pi | `pi --mode rpc` child process plus Orca's Pi extensions | `orca/src/main/pi/rpc/launch/rpc-launch.ts:196-209` |
| Antigravity | `agy acp` (ACP), on the user's own `agy` sign-in for a Google account, else on a home directory Orca owns | `orca/src/main/antigravity/antigravity-acp-launch-spec.ts:1-2` |
| Copilot and 21 others | ACP, one launch description each (23 ACP entries including Antigravity and Copilot) | `orca/src/main/acp/launch/acp-launch-registry.ts:211-235` |

**The interface an adapter implements.** Four pieces:

1. A *definition*: the Harness's capabilities and which saved options it accepts (`orca/src/main/native-chat/agent-session-wire/providers/structured-agent-definition.ts:18-48`).
2. *Metadata*: how to find the program, list models, pick the account and decide where it can run (`orca/src/main/runtime/agent-session/installation/structured-agent-runtime-registration-types.ts:129-158`).
3. An *adapter* (`providers/structured-agent-session-adapter.ts:176-395` and the three files it extends). Required: `open`, `acquire` (start or attach the process), `dispatch` (send input), `cancelTurn`, `answerPrompt`, `setOption`. Dozens of optional members cover rewind, fork, compaction, goals, MCP, naming, account switching and restart recovery.
4. For ACP, a launch description plus a **dialect**, per-Harness code for behaviour beyond the standard (`orca/src/main/acp/acp-dialects/`; the contract alone is 451 lines).

**The shared event model** is Orca's journal. Its item kinds are `message`, `tool-call`, `diff`, `approval`, `question`, `status`, `turn` and a few Orca cards such as agent hand-offs (`orca/src/shared/agent-session/journal/agent-session-journal-types.ts:315-323`). A message holds blocks: text, tool call, tool result, image reference, subagent, subagent group and background task (`agent-session-journal-schemas.ts:40-99`).

Adapters reach the journal by two routes. ACP and Pi emit a neutral stream of timeline events (turn open and end, item open, update and close, text delta, request open, context usage and so on; `orca/src/main/native-chat/agent-session-timeline/provider-timeline-event.ts:57-160`) which one shared assembler turns into rows. The Claude and Codex drivers have their own translators that write journal rows directly (for example `orca/src/main/codex/structured/journal/codex-structured-journal-sink.ts`); I found no use of the timeline assembler in either folder.

**How it stays the same across Harnesses.** Capabilities are declared per definition, with the rule "Branch on declared capabilities, not agent names. Sessions may narrow them" but never widen them (`orca/src/shared/agent-session/capabilities/agent-session-capabilities.ts:1-31`). Where a Harness lacks a feature, Orca often emulates it: rewind and fork become a fresh Harness conversation that is handed the kept history (`portableRewind`, `fork: 'portable'`, `orca/src/main/acp/session/acp-structured-agent-definitions.ts:34-41`), and a queued message stands in for mid-turn steering. Permission handling is declared as `provider` (the Harness enforces it) for Claude, Codex and Pi, and `orca` for ACP Harnesses, meaning Orca answers the approval requests the Harness chooses to send according to the chat's setting; the code notes this "is not sandboxing" (`agent-session-capabilities.ts:29-30`; `acp-structured-agent-definitions.ts:53`). Pi chats offer no permission modes at all, because "Pi asks no approvals, so its chats run with every tool it has" (`orca/src/shared/agent-launch/permissions/agent-chat-permission-support.ts:82-84`).

**What falls outside it.**

- A provider message with no matching kind becomes a `status` row that keeps the raw payload, size-bounded, beside a readable line (`providerFrame`, `orca/src/main/native-chat/agent-session-wire/providers/unhandled-provider-frame.ts:106-215`).
- Tool input is typed `unknown`.
- A reader that meets a kind written by a newer build keeps it and draws nothing, and never deletes it (`agent-session-journal-schemas.ts:1-6`, `agent-session-journal-open-union.ts`).
- Harness names still appear in shared paths, for example Codex-only branches when unknown messages are worded (`unhandled-provider-frame.ts:115-200`).

**Tools in the other direction.** Orca offers its own functions to agents as an `orca` command-line program plus Agent Skills (instruction folders the Harness loads), for example `orca orchestration send` to message another agent (`orca/skills/`; `orca/docs/site/content/docs/cli/orchestration.mdx:10`). I found no MCP server exposing Orca's functions; the MCP server code I saw bridges the user's own MCP servers.

**Terminal dependence and `node-pty`.** Terminals are central to Orca. A Rust PTY host does the work, with a patched `node-pty` as fallback (`orca/docs/ARCHITECTURE.md:57`); `node-pty` is also used for plain SSH terminals and WSL discovery (`orca/src/main/ssh/plain-ssh-terminal/plain-ssh-terminal-sessions.ts:3`, `orca/src/main/wsl/discovery/wsl-console-running-distros.ts:47`). Outside structured chat, Orca learns what an agent is doing from hooks that post to a local server, and from status escape codes the program writes into its terminal output (`orca/src/main/agent-hooks/README.md`). Terminal-backed chat also reads the terminal screen: after pasting a message it reads the Harness's input line until the whole text shows, then presses Enter (`orca/src/renderer/src/components/native-chat/session/terminal/send/native-chat-paste-landed.ts:46-60`), and some slash commands that open a full-screen menu switch the user to the terminal (`orca/src/shared/native-chat/input/commands/native-chat-slash-commands.ts:24`).

Structured chat needs no PTY for the conversation, and Orca's ACP client declares that it offers no terminal and no file access to the agent (`orca/src/main/acp/protocol/acp-session-runtime-options.ts:44-49`). The terminal still appears for installing Antigravity and for some sign-ins (`native-chat.mdx:31,36`), and WSL and SSH sessions fall back to terminal-backed chat (`native-chat.mdx:10`).

**Cost visible.** At this commit the Claude, Codex, Pi and ACP folders hold about 173,000 lines and the structured-chat folder (`src/main/native-chat/`) about 180,000, tests excluded (counted with `git diff --shortstat`). A lint rule caps files at 300 lines (`orca/.oxlintrc.json:534`), which explains the very large number of small files. Orca also has to reconcile its journal with transcripts the Harness writes itself, for instance in many `orca/src/main/antigravity/antigravity-transcript-reconcile*` files.

### Side by side

| Question | T3 Code | Orca |
|---|---|---|
| Claude Code, Codex, Pi, Antigravity | Agent SDK, `app-server`, `--mode rpc`, `agy acp` | The same four routes |
| Any other CLI | Only through ACP or a written adapter | Through the terminal |
| Required adapter surface | Nine session operations plus `openSession`, capabilities and transition planning | Six operations plus definition and metadata |
| Where Harness differences live | Inside adapters; a stated strict-ACP rule for third-party agents, with small per-agent files | Adapters plus per-Harness ACP dialects |
| Shared model | 27 turn-item types | 7 core item kinds plus message blocks and cards |
| Unknown data | Dropped by older readers (turn items); `dynamic_tool` for unknown tools | Kept and left undrawn; raw frame stored in a status row |
| Permissions for ACP agents | T3 answers approval requests per thread mode (`client-boundary`) | Orca answers approval requests per chat mode (`approvalEnforcement: 'orca'`) |
| Permissions for Pi | Added by a T3 extension inside Pi | None offered |
| Tools for agents | MCP server injected into each thread | Command-line program plus skills |
| Terminal in the conversation | None | Optional surface, and the only one for many Harnesses and for WSL/SSH |

Trade-offs visible:

- **Reach against uniformity.** Orca's terminal route supports any command-line agent on day one, at the cost of a second and third way to show a conversation, screen reading, hooks and transcript decoders. T3 Code supports fewer Harnesses and has one way.
- **Strict against tolerant ACP.** T3 Code's rule is to decline workarounds, so a deviating agent degrades. Orca writes a dialect per agent, so more features work and there is more code to maintain per agent.
- **Both route the four Harnesses DM Bench plans first the same way**, and both still have large Harness-specific adapters for Claude and Codex. A small shared event list did not keep adapters small (inference from the line counts).

## Sessions

### T3 Code

**Where and who owns it.** The server owns the record, in SQLite. "Persisted projections are the source of truth" and the Thread "survives provider process exits" (`t3code/docs/internals/01_architecture.md:32-33`, `00_glossary.md:15`). The Harness also keeps its own transcript; T3 stores only a reference to it.

**What is stored per Session.**

| Record | Content | Source (`orchestrationV2.ts`) |
|---|---|---|
| App thread | title, Project, Harness instance, Model selection, permission mode, plan/act mode, branch, worktree, linked PRs and issues, fork and subagent lineage, `activeProviderThreadId` | `:613-712` |
| Provider thread (one per Harness conversation used by the thread) | Harness, instance, `nativeThreadRef` (the Harness's own session id), conversation head, first and last run, handoff ids, context usage, pending background tasks | `:1441-1476` |
| Provider session (the running process) | status, working directory, Model, capabilities, last error | `:1279-1306` |
| Runs, attempts, provider turns, nodes | execution history and token usage | `:971`, `:1549-1588` |
| Messages and turn items | what is rendered | `:1769`, `:2246-2505` |
| Context handoffs and transfers | the exact history text given to a new Harness, what was omitted, delivery status | `:1494-1547` |
| Runtime requests, plans, checkpoints | approvals, questions, plans, workspace snapshots (hidden Git refs) | `:1613`, `:1846`, `:1880` |

The tables are named `orchestration_v2_projection_*`, plus `orchestration_v2_events` and `orchestration_v2_command_receipts` (`t3code/apps/server/src/persistence/Migrations/`).

**The record is not a permanent event log.** The log keeps only a bounded replay window, so current state cannot be rebuilt from it (`01_architecture.md:46-48`). Old tool calls, output and reasoning can be deleted by an opt-in setting; the text a later Harness needs is in the messages (`:50-57`).

**When the Model or Harness changes mid-Session.** A policy function picks one of five outcomes (`t3code/apps/server/src/orchestration-v2/ProviderSessionTransitionPolicy.ts:29-84`):

| Change | Outcome |
|---|---|
| Nothing relevant | reuse the running session |
| Model or option, adapter says it can apply it | switch in the same session |
| Permission mode, working directory, or another instance that shares the same Harness data directory, or adapter needs it | restart the Harness process and resume its native conversation |
| Different Harness, or an instance with a different data directory (`continuationKey`), or no conversation yet, or the adapter demands it for a Model change | new native conversation with a **handoff** |
| Instance unavailable or adapter cannot classify | reject |

**What the handoff is.** T3 does not convert one Harness's transcript into another's format. It selects messages and key activity from its own record into a text block, within a budget of 16,000 tokens by default (1,024 to 64,000) (`t3code/packages/provider-core/src/server/handoffBudget.ts:16-22`). The user documentation says reasoning traces, raw tool-call state and attachments are not copied, omitted history is referenced so the agent can fetch it with a thread-reading tool, and Codex receives historical messages directly where supported (`t3code/docs/user/portable-handoffs.md:5-12`). No Model is called to summarise in the path I read (`prepareProviderHandoff` selects and renders the text itself, `t3code/apps/server/src/orchestration-v2/ContextHandoffService.ts:651-750`; the strategy is named `full_thread_summary` all the same).

**Switching back.** If the thread already has a native conversation for the target Harness, only the runs since it last saw the thread are handed over (`delta_since_target_last_seen`); otherwise the whole history (`full_thread_summary`) (`Orchestrator.ts:11035-11135`).

**Other routes in and out.** T3 can scan for and import sessions that Claude Code, Codex or Pi created outside T3 (`t3code/packages/contracts/src/agentSessions.ts:5`; `rpc.ts:1968-1980`). A thread can also move to another Host with its conversation and code; the original then becomes read-only (`t3code/docs/user/remote-access.md:113-121`).

**Cost visible.** When a change restarts and resumes the same native conversation and the old process still has background work, T3 holds the queue; a handoff to a new conversation proceeds and leaves the busy process up (`t3code/apps/server/src/orchestration-v2/Orchestrator.ts:3450-3480`). Between two accounts of Codex, continuing one conversation needs a shared `CODEX_HOME` and a "shadow home" (`t3code/docs/user/providers-codex.md:16-36`); Claude threads can only move between instances sharing a configuration directory (`providers-claude.md:25`). Migrating from V1 kept messages but not live Harness sessions, run records, checkpoints, tool activity or approvals (`t3code/docs/user/thread-migration.md:5-12`).

### Orca

**Where and who owns it.** For structured chat the Host owns the record, in a SQLite database, `agent-session-domain.db`, in the Orca profile folder (`orca/src/main/native-chat/agent-session-journal/database/journal-host-database.ts:17-25`; it replaced `agent-session-journal.db`, and before that older files, hence many `journal-legacy-*` files). The Harness keeps its own transcript; Orca stores a reference to it and can import from it when its own record is behind (`reconcileAtRestHistory`, `orca/src/main/native-chat/agent-session-wire/providers/structured-agent-session-adapter-account.ts`; `catchUpGoneRun`, `structured-agent-session-adapter.ts:176-395`).

For a Harness in a **terminal** there is no such record: Orca holds terminal scrollback and status, and lists past conversations by scanning the transcript files the Harness left on disk (`orca/docs/site/content/docs/agents/session-history.mdx:8`).

**What is stored per structured Session.**

| Record | Content | Source |
|---|---|---|
| Session record (one JSON document) | Where it runs (Host, WSL distro, workspace), the Harness, a chain of provider handles, the account directory, options including Model, permission mode, name, launch arguments, fork origin, pending Harness switch, a lease | `orca/src/shared/agent-session/lifecycle/agent-session-record.ts:128-200` |
| Provider handle chain | For each Harness conversation: protocol, Harness, the Harness's own id, an adapter-private resume cursor, and whether it was created, adopted, resumed or forked. At most 256 links | `lifecycle/provider-handles/agent-session-provider-handle.ts:36-75` |
| Lease | Which process may write to the conversation, with the fence counter | `agent-session-record.ts:97-126` |
| Journal items | The rendered history, one row per item with its JSON body | `journal_items` in `journal-domain-schema-001.ts:93-147` |
| Queue, submissions, receipts, tabs, attachment claims | Unsent follow-ups and proof of what reached the Harness | `journal-domain-schema-001.ts` |

A finished tool call's saved output is capped at 64 KiB, keeping its start and end (`orca/src/main/native-chat/agent-session-journal/journal-tool-output-cap.ts:14-15`); copies sent to clients may be cut further and are marked, with the original length and a hash (`agent-session-journal-types.ts:45-56`).

The single-writer lease reflects a real hazard: if the same conversation is open in a terminal that might still write to it, chat refuses to send (`native-chat.mdx:131`).

**When the Model changes mid-Session.** The record keeps the new Model in its options. Orca applies it to the running process where the protocol allows (for Claude, the SDK's `setModel`: `orca/src/main/claude/structured/launch/claude-structured-options.ts:159`), restarts the process where it must (`:31-56`), and writes a "model switched" row into the history.

**When the Harness changes mid-Session.** Orca's code supports switching Harness inside one chat, and the release flag is on (`orca/src/shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release.ts:2`). The user documentation I read describes only "Hand off to agent", which opens separate work; I did not run the app to see the in-chat control.

1. The pick is staged and applies to the next turn, once the old Harness owes no work such as background tasks (`structured-agent-session-provider-switch-commit.ts:73-110`).
2. The record keeps the same Session id and changes its Harness. The handle chain is emptied, and the old chain is set aside in a pending **handoff** (`orca/src/main/runtime/agent-session/records/agent-session-record-provider-switch.ts:75-156`).
3. A row "Switched from X to Y" is added to the history (`structured-agent-session-provider-handoff.ts`, `writeOwedProviderSwitchDivider`).
4. The next message carries a text excerpt of the earlier conversation, between a preamble telling the agent to treat it as background and a closing line (`structured-agent-session-provider-handoff.ts:50-58,257-340`). The budget is 36,000 characters (`orca/src/shared/agent-session/requests/agent-session-context-budget.ts:3`). The first request and the latest exchange have priority, tool evidence is budgeted separately, reasoning is left out (`orca/src/shared/native-chat/transcript/agent-session-handoff-context.ts:17-130`). The text is assembled from the journal; I found no Model call (inference).
5. The handoff is cleared once the new Harness accepts a turn (`structured-agent-session-handover.ts:297-300`).

**Switching back.** Before the new Harness has accepted anything, switching back restores the old Harness conversation exactly (`canRestorePreviousProviderHandleChain`, `agent-session-record-provider-switch.ts:50-72`). After that the old handle chain is gone from the pending handoff, so switching back starts a new conversation with another excerpt (inference from the same function).

**Permissions across a switch.** A switch never widens what the chat may do, and a chat that asks for approval cannot move to a Harness that cannot ask (`structured-agent-session-provider-handoff.ts:151-183`).

**Other routes.** A chat can be forked, or a copy continued in a terminal and the reverse; the original is unchanged (`native-chat.mdx`, "Continue a conversation in chat or the terminal"). An earlier design that handed one conversation between terminal and chat in place was removed; the record still reads its old values so older data loads (`agent-session-record.ts:76-81`).

**Cost visible.** Persisted shapes may only be extended, never tightened, because older apps and phones read them (`agent-session-journal-schemas.ts:1-6`), and a newer row version makes older builds keep a chat read-only (`agent-session-journal-types.ts:29-37`).

### Side by side

| Question | T3 Code | Orca |
|---|---|---|
| Owner of the record | Server, SQLite | Host runtime, SQLite (structured chat only) |
| Shape | Normalised tables for thread, runs, items, handoffs | A record document plus an item journal |
| Harness conversation | One provider thread per Harness used, all kept | One active handle chain; the previous one only until the switch is used |
| Model change | Policy chooses reuse, switch, restart or handoff | Apply live or restart |
| Harness change | New native conversation with a handoff | The same |
| Handoff budget | 16,000 tokens by default, configurable | 36,000 characters, fixed |
| Switching back | Resumes the earlier conversation and sends only what it missed | Starts a new conversation once the other Harness has been used |
| Handoff recorded | The exact text, omissions and delivery status | A pending flag and a divider row; I did not find the sent text stored |

Both answer the question DM Bench's vision raises the same way: neither translates one Harness's transcript file into another's. Each keeps its own record of the Session and, on a switch, tells the new Harness a budgeted summary-by-selection in plain text. Reasoning, raw tool state and (in T3 Code's documented case) attachments are lost to the new Harness.

Trade-off visible: T3 Code's keeping of every provider thread makes switching back cheap and preserves the Harness's own memory of its earlier turns, at the cost of more records and a transfer bookkeeping layer. Orca's single chain is simpler and loses that memory.

## Modules

### T3 Code

- A pnpm monorepo: `apps/*` and `packages/*` (`t3code/pnpm-workspace.yaml`).
- `packages/contracts` holds wire schemas only; `packages/client-runtime` holds all non-rendering client logic, shared by web and both phone apps (`t3code/docs/internals/18_client-parity.md:28-36`).
- Each Harness is meant to be a `packages/provider-<name>` package that imports only `provider-core`, contracts and shared, and reaches the server through a `ProviderHost` interface (`t3code/docs/internals/03_providers.md:22-26`). Pi, Cursor, OpenCode, Kiro, Muse, fx and ACP follow this. **Claude, Codex and Antigravity have their adapters inside the server** (`t3code/apps/server/src/orchestration-v2/Adapters/`, `t3code/apps/server/src/provider/`), so three of the four Harnesses DM Bench plans first do not follow the package rule yet.
- Source control follows the same pattern: `source-control-core` plus one package per forge (GitHub, GitLab, Azure DevOps, Bitbucket, Forgejo and others), each with a `server/` half and a `shared/` half (`t3code/packages/source-control-*`). Issue trackers (Linear, Jira) and secret providers are also separate packages.
- Boundaries are partly enforced by lint: restricted imports, including on forge `shared/` folders, and custom rules in `oxlint-plugin-t3code` (`t3code/vite.config.ts:532-800`).
- Server features are services called by thin transport handlers, so the WebSocket, MCP tools, scheduled tasks and command line all reach the same method (`t3code/docs/internals/02_effect-services.md:8-26`).
- Cost visible: every user-visible feature must ship on web, desktop, and two phone apps in the same pull request, and every adapter needs a decision for it (`t3code/AGENTS.md`, "Hit every surface").

### Orca

- One application package with folders by process: `src/main`, `src/renderer`, `src/shared`, `src/preload`, `src/cli`; `mobile/` and `cloud/` are separate workspaces (`orca/pnpm-workspace.yaml:1-9`). Only one library, the process launcher, is split out as its own package (`orca/src/packages/process-host/README.md`).
- The architecture document has a "Where does X go?" table that names the folder for each kind of addition (`orca/docs/ARCHITECTURE.md:71-85`).
- **Harnesses** each have a folder (`orca/src/main/<agent>/`) and are listed in registries; shared code looks them up there (`structured-agent-definition.ts:1`: the registry owns lookup "instead of agent-name branches"). The registration switch still names `pi`, `codex`, `claude` and `acp`, plus special cases for Cursor and OpenCode (`orca/src/main/runtime/agent-session/installation/structured-agent-runtime-registrations.ts`).
- **Source control** goes through one `ForgeProvider` shape (find the repository, find a review, create a review) with GitHub, GitLab, Bitbucket, Azure DevOps and Gitea implementations (`orca/src/main/source-control/forge-provider.ts:47-60`). Issue trackers are a separate list of four (`orca/src/shared/work-items/task-providers.ts:1`).
- **Process boundaries** are checked by tooling: a CI script fails if the runtime, the headless server, the command line or the structured-chat folders import Electron (`check-runtime-electron-ratchet.mjs:1-30`).
- **Plugins**: a manifest-based system with data-only, sandboxed-interface and trusted-worker levels, installed from catalogues (`orca/docs/reference/plugin-authoring.md:19-28`).
- Cost visible: one package means boundaries rest on convention, lint rules and custom scripts.

### Side by side

| Question | T3 Code | Orca |
|---|---|---|
| Unit of separation | Workspace packages with import rules | Folders in one package with registries and checks |
| A Harness | A package (except Claude, Codex, Antigravity) | A folder under `src/main/` |
| A forge | A package each, with server and shared halves | An object behind one interface |
| Shared client logic | `client-runtime`, used by web and both phone apps | `src/shared/`, partly imported by the phone app |
| Third-party plugins | None found | A plugin system |

Trade-off visible: T3 Code's packages make a forbidden import a lint error, and its largest adapters still sit inside the server. Neither app can switch a Harness feature on or off as an installed module; in both, adding a structured Harness means code in the app (Orca's terminal route and a new ACP agent in T3 Code's registry excepted).

## Stack

### T3 Code

| Layer | Choice |
|---|---|
| Language | TypeScript. Effect framework on server and shared code. Small native helpers in Swift, C and Rust (`t3code/native/`) |
| Server | Node, SQLite |
| Web interface | React, Vite, TanStack Router, Zustand, Tailwind, Base UI, Tiptap (composer), `@t3tools/terminal-ghostty` (built on the Ghostty terminal library) for the built-in terminal |
| Desktop shell | Electron 44.13.3, electron-builder |
| Phone | React Native 0.88 with Expo 58; a second client on Nitro UI (Margelo's renderer on the Hermes engine with UIKit and AndroidX, no React Native) |
| Cloud | Cloudflare Workers and tunnels, Postgres (`t3code/infra/relay/package.json`); Clerk for accounts |

Sources: `t3code/apps/*/package.json`, `t3code/docs/internals/06_t3-connect.md`, `t3code/apps/mobile-nitro/README.md`.

**Documented reasons.** The pull request that introduced the Nitro client as a trial ([#49141](https://github.com/pingdotgg/t3code/pull/49141), merged 2026-12-05, fetched 2026-12-24) reports measurements in its favour: against the React Native release build, 37% smaller on the iOS simulator, 24% smaller JavaScript bytecode, and about 14% less idle memory on one simulator. I found no written reason for Electron, React Native or Effect in the internal documents I read (the Effect document gives rules for using it, not why it was chosen).

### Orca

| Layer | Choice |
|---|---|
| Language | TypeScript 7; Rust and platform code for native helpers (`orca/native/`); Node 24 |
| Host runtime | Inside Electron main, or plain Node (`orcad`); SQLite through Node's built-in `node:sqlite` |
| Window and web interface | React 19, Vite, Zustand, Tailwind 4, Radix, xterm.js (terminal), Monaco (code editor) |
| Desktop shell | Electron 45.8.0, electron-builder |
| Phone | React Native 0.88 with Expo 58, xterm.js in a web view, plus web pages the Host can deliver |
| Protocol and checks | zod schemas, `ws` WebSockets, `tweetnacl` encryption |
| Cloud | Orca Relay, push gateway and connector contract in `orca/cloud/` |

Sources: `orca/package.json:248-441`, `orca/mobile/package.json:37-85`, `orca/src/main/sqlite/sync-database.ts:3`, `orca/mobile/terminal-output-streaming-findings.md`, `orca/cloud/README.md`.

**Documented reasons.** I found no written reason for Electron, React Native or Rust in the documents I searched. Reasons are given for smaller choices, mostly in code comments, such as why the runtime must stay free of Electron (it also runs headless, `orca/docs/ARCHITECTURE.md:77`).

### Side by side

The two chose the same base: TypeScript everywhere, a Node host, SQLite, React, Electron and React Native. They differ inside it. T3 Code is built on the Effect framework and typed RPC, keeps native code small and is trying a second phone renderer for speed and size. Orca uses plain TypeScript with zod, carries much more native code (PTY host, computer use, operating-system integration) and ships xterm.js and Monaco.

One point bears on DM Bench's vision: Monaco is in Orca's desktop interface, while its phone app does not use it (no `monaco` in `orca/mobile/package.json`), in line with the finding of ticket #15 that Monaco rules out phones.

## Could not verify

- **Behaviour at run time.** Nothing was built or run. All statements about what happens come from code, comments and documents.
- **Orca's in-chat Harness switch.** The code and release flag are there; the user documentation I read does not describe it, and I did not see the control.
- **Orca's relay.** I did not read the relay server, so "the relay only sees encrypted frames" rests on a client-side comment about end-to-end encryption.
- **Orca's window layout ownership.** The move from window to host is part done; which workspaces use which path was not traced.
- **Orca's multi-user features** ("teammate" views, bot sharing): seen in the code, not studied.
- **What happens to Orca's kept Harness processes on an ordinary quit**, as opposed to an update or restart.
- **Completeness of "I found no" statements** (draft sync, Orca MCP server, Model call in a handoff, stored handoff text, `tailscale serve` in Orca, a plugin system in T3 Code). Each rests on searches of very large code bases.
- **Why either project chose its stack.** No written reasons found beyond those quoted.
- **Trade-offs from history.** Both clones are shallow, so commit messages and earlier designs could not be read. Only two T3 Code pull requests were fetched.
- **Line counts** include comments and measure size, not difficulty.

## Facts the waiting decisions should weigh

These are facts and trade-offs. The decisions are open.

**Host and Remote**

- A separate host process with one protocol for every client, the desktop window included, is what T3 Code does. Orca's window has a second path, and its findings record a bug from that split: phones saw no terminal output.
- A desktop app that owns the host stops serving Remotes when it closes. For unattended machines T3 Code adds a background service and Orca a headless build (`orcad`). Orca's detached daemon keeps processes alive but does not serve Remotes (inference).
- Reconnection over phone networks is where Orca recorded failures (parked retry, half-open socket). Both apps resume by cursor and fall back to a full snapshot.
- Clients and Hosts update at different times. Both advertise capabilities instead of requiring equal versions (`t3code/docs/internals/05_remote.md:77-79`; Orca's `protocol-version.ts`), and both require stored or transmitted data to stay readable across versions (`01_architecture.md:46-48`; Orca's `agent-session-journal-schemas.ts:1-6`).
- Permission to run an agent is permission to run commands as the Host's user. Both apps say so. This limits what roles can guarantee on one Host, which matters for the vision's user management.
- For the invite link in the vision: both use a short-lived pairing offer exchanged for a revocable per-device credential. T3 Code's offer works once and lasts 5 minutes; Orca's lasts 10 or 60 minutes and, with current versions, dies once used.

**Harness contract**

- Both ended with a small required core and many optional, capability-declared operations. T3 Code's interface file is 1,171 lines and Orca's adapter type about 400 plus its parts; neither stayed small.
- The Claude Code adapter is large in both. A contract designed from Claude Code alone would not show what ACP and Pi lack (ticket #3).
- Both apps end up enforcing permissions themselves where a Harness cannot: both answer approval requests for ACP agents, and T3 Code adds approvals to Pi with an extension while Orca offers Pi no modes. Such enforcement covers only what the Harness asks about or what a hook can intercept, and is not a sandbox. The vision's one permission setting across Harnesses meets this directly.
- For other missing features, both fall back to a text handoff (fork in both, rewind in Orca) or switch the capability off.
- Whether unknown Harness output is kept or dropped is a contract decision. Orca keeps the raw payload of a message it does not handle, and keeps but does not draw row kinds from newer builds. T3 Code types unknown tools as `dynamic_tool` and older clients drop newer row types.
- Offering the app's own functions to agents (for cross-Harness subagents) was done two ways: an injected MCP server (T3 Code, also usable by outside bots) and a command-line program plus skills (Orca).

**Who owns the Session record**

- Both apps own it and treat the Harness's conversation as a referenced, replaceable thing. Neither found it necessary to translate transcript formats.
- What the new Harness gets on a switch is text selected from the app's record, so the record must hold messages and tool activity in a neutral form from the first day.
- Keeping one Harness conversation per Harness used (T3 Code) makes switching back cheap. Keeping one (Orca) is simpler and forgets.
- If a Harness can also be used outside the app on the same conversation, the two records drift. Orca carries a lease and reconciliation code for this; the vision's later session import meets the same thing.

**Modules and stack**

- Adding a Harness without changing app code is possible only through Orca's terminal route and, in T3 Code, for ACP agents (from a registry or a local command). The vision's plug-and-play goal goes beyond what either did here.
- Rendering without any terminal is achievable for the four Harnesses DM Bench plans first: both do it. T3 Code still interprets colour codes and cursor movements inside command output, and both fall back to a terminal for some sign-ins or installs.
- The TypeScript and web-technology stack hypothesis matches what both chose. Orca's added native code follows from owning terminals, which DM Bench rules out, and from computer use, which the vision wants to display (inference).

## What was removed before publishing

Nothing. The research read public repositories only. The file holds no tokens, keys, account ids or personal addresses.
