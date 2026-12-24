# How T3 Code and Orca split host and clients, drive harnesses and store sessions

Research for ticket #4. Work in progress.

## Short answer

## Sources and how to read this file

All file citations are to two shallow clones, read on 2026-12-24 and not altered. Paths start with `t3code/` or `orca/`, and `:12-20` means lines 12 to 20.

| Clone | Commit | Commit date |
|---|---|---|
| `t3code` (`pingdotgg/t3code`) | `fa1b6d7fcf09d70078c60f68d6860765f3045faf` | 2026-12-24T01:56:54-08:00 |
| `orca` (`stablyai/orca`) | `bcf5e20a769d983f8f407b3952423469fe700707` | 2026-12-24T01:58:34-08:00 |

Words used here: **Harness**, **Model**, **Session**, **Project**, **Host** and **Remote** are used as in `GLOSSARY.md`. Both apps say "provider" for a Harness. T3 Code says "environment" for one server on a Host, "thread" for a Session, and "provider session" or "native thread" for the Harness's own conversation. An **adapter** is the code that translates one Harness's protocol into the app's own model. **RPC** (remote procedure call) is calling a named method on the other side of a connection.

"States" marks what a document or the code says. "Inference" marks my reading of it. Neither app was built or run, and no Harness was run.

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

**What falls outside it.**

- Any tool without its own type becomes `dynamic_tool`, with `input` and `output` typed as unknown (`orchestrationV2.ts:2491-2503`).
- A thread snapshot may carry an untyped `providerPayload` (`ProviderAdapter.ts:751-758`).
- Newer item types a client does not know are dropped by the decoder (`orchestrationV2.ts:2510-2535`).
- Harness-specific quirks live inside adapters. The documented traps (lazy option advertisement, early Stop, work outliving a turn) are listed at `03_providers.md:97-117`.
- ACP agents that deviate from the specification get no workaround (`03_providers.md:14-21`).

**Tools in the other direction.** T3 injects its own authenticated MCP server (MCP, Model Context Protocol, is how a Harness is given extra tools) into each thread (`03_providers.md:75-76`). Through it an agent can delegate to another Harness or Model, read and message other threads, and schedule tasks (`t3code/apps/server/src/mcp/toolkits/orchestrator/tools.ts:86-391`). The same endpoint is open to outside agents with OAuth (`t3code/docs/user/outside-agents.md`).

**Rendering without a terminal.** Adapters turn Harness messages into the turn items above, and the clients draw those as their own components. One piece of terminal emulation remains: command output is text that may hold colour codes and cursor movements, so a shared function keeps the last 64 lines cursor-addressable and turns colour codes into styled spans (`t3code/packages/shared/src/terminalOutput.ts:10-15,47-50`, used by `t3code/apps/web/src/components/chat/CommandOutputPanel.tsx:3`).

**Terminal dependence and `node-pty`.** `node-pty` (a library that runs a program in a pseudo-terminal) is imported by T3's built-in terminal only (`t3code/apps/server/src/terminal/NodePtyAdapter.ts:42`, wired at `t3code/apps/server/src/server.ts:325`); the desktop app also loads it in a check for Windows Subsystem for Linux (`t3code/apps/desktop/src/wsl/DesktopWslEnvironment.ts:500-525`). The terminal is a user feature (`t3code/docs/user/terminal.md`), also runs project setup scripts, parsing shell output for a marker (`t3code/apps/server/src/project/ProjectSetupScriptRunner.ts:296-345`), and is the fallback for signing in to a Harness ("Do it in a terminal instead", `t3code/docs/user/providers-claude.md:12`). Conversation rendering does not use it.

Separately, ACP lets an agent ask the client to run a command for it (`terminal/create`). T3 offers this to ACP Registry agents and runs the command as an ordinary child process with captured output, not in a pseudo-terminal (`t3code/packages/provider-acp/src/server/clientTerminals.ts:10-11,160-170`; `t3code/packages/provider-acp-registry/src/server/adapter.ts:437`).

**Cost visible.** Line counts at this commit, comments included: Claude adapter 19,302, Codex adapter 11,881, shared ACP adapter 13,643, Pi adapter (`packages/provider-pi/src/server/adapter.ts`) 5,797, orchestrator 21,587. The current orchestration ("V2") replaced an earlier one in pull request [#2829](https://github.com/pingdotgg/t3code/pull/2829) (opened 2026-05-27, merged 2026-10-02, +380,729 / −203,651 lines in 1,912 files, fetched 2026-12-24), whose description lists many issues it closes, including identity of messages, queue ownership and delegated children. Adapter behaviour is tested with replay fixtures recorded from the real Harness (`03_providers.md:89-95`).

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

## Modules

### T3 Code

- A pnpm monorepo: `apps/*` and `packages/*` (`t3code/pnpm-workspace.yaml`).
- `packages/contracts` holds wire schemas only; `packages/client-runtime` holds all non-rendering client logic, shared by web and both phone apps (`t3code/docs/internals/18_client-parity.md:28-36`).
- Each Harness is meant to be a `packages/provider-<name>` package that imports only `provider-core`, contracts and shared, and reaches the server through a `ProviderHost` interface (`t3code/docs/internals/03_providers.md:22-26`). Pi, Cursor, OpenCode, Kiro, Muse, fx and ACP follow this. **Claude, Codex and Antigravity have their adapters inside the server** (`t3code/apps/server/src/orchestration-v2/Adapters/`, `t3code/apps/server/src/provider/`), so three of the four Harnesses DM Bench plans first do not follow the package rule yet.
- Source control follows the same pattern: `source-control-core` plus one package per forge (GitHub, GitLab, Azure DevOps, Bitbucket, Forgejo and others), each with a `server/` half and a `shared/` half (`t3code/packages/source-control-*`). Issue trackers (Linear, Jira) and secret providers are also separate packages.
- Boundaries are partly enforced by lint: restricted imports, including on forge `shared/` folders, and custom rules in `oxlint-plugin-t3code` (`t3code/vite.config.ts:532-800`).
- Server features are services called by thin transport handlers, so the WebSocket, MCP tools, scheduled tasks and command line all reach the same method (`t3code/docs/internals/02_effect-services.md:8-26`).
- Cost visible: every user-visible feature must ship on web, desktop, and two phone apps in the same pull request, and every adapter needs a decision for it (`t3code/AGENTS.md`, "Hit every surface").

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

## Could not verify

## Facts the waiting decisions should weigh

## What was removed before publishing
