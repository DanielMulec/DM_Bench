# Controlling Antigravity, Pi and Codex without a terminal

Research for [ticket #3](https://github.com/DanielMulec/DM_Bench/issues/3). Fetched and probed on 2026-12-24 on Daniel's MacBook. GitHub Copilot was left out at Daniel's request.

## Short answer

- All three harnesses run as a child process that exchanges one JSON object per line: Antigravity through `agy acp`, Pi through `pi --mode rpc`, Codex through `codex app-server`.
- On all three, a probe showed streamed text, tool calls with results, file edits, interrupting, adding input to a running turn, switching model mid-session and resuming a stored session with usage data.
- **Permissions differ most.** Pi asks for none by itself. Codex splits them into a sandbox and an approval policy. In Antigravity and Codex the answer is a choice only: no reason text, no edited tool input.
- **Visibility differs.** Antigravity showed a subagent as a single tool call. Codex sent reasoning items with no text in the probe. Pi has no built-in plan mode or subagents.
- **Sessions live in three unrelated stores**: SQLite per conversation (Antigravity), a documented JSONL tree (Pi), JSONL plus SQLite (Codex).
- **Sign-in**: each route reused a credential the user had connected. Each vendor's terms limit what a third-party or commercial app may do with it.

## How to read this

Three kinds of statement are kept apart:

- **[doc]**: a source states it (documentation, published source, type definition).
- **[probe]**: a program on this machine showed it. The captured stream is in [`assets/other-harnesses-control/`](assets/other-harnesses-control/).
- **[inference]**: my conclusion from the two above.

Terms used below:

- **JSONL**: one JSON object per line.
- **JSON-RPC**: a convention for requests, responses and notifications in JSON.
- **ACP** (Agent Client Protocol): an open JSON-RPC protocol between an interface (the *client*) and a harness (the *agent*), specified at <https://agentclientprotocol.com>.
- **App server** / **RPC mode**: Codex's and Pi's own names for a long-running process that takes commands on standard input and streams events on standard output.
- **SDK**: a library that embeds or wraps a harness inside your own program.
- **Turn**: the work from one user prompt until the harness stops.

"Claude Code contract" means the list the ticket supplies: streamed text and thinking, tool calls with results, file edits, permission requests answered by the driver, interrupting, model switching, resumable sessions, usage data. I did not research Claude Code; ticket #2 does. Where I mention what Claude Code offers, it comes from a short look at the types in `anthropics/claude-agent-sdk-python` (commit `6194733`) and ticket #2 is the authority.

### Versions

| Harness | Installed version | Notes |
|---|---|---|
| Antigravity CLI (`~/.local/bin/agy`) | **1.6.4** | Was 1.6.2 at the first command. The CLI's own background updater replaced the binary during the first read-only commands [probe]. Later probes set `AGY_CLI_DISABLE_AUTO_UPDATE=true`, the documented opt-out. |
| Pi (`/opt/homebrew/bin/pi`) | 1.11.0 | |
| Codex CLI (`/opt/homebrew/bin/codex`) | 0.179.0 | |

### Sources read

| Source | Where | Version read |
|---|---|---|
| Antigravity docs | `https://antigravity.google/docs/<page>.md`, `https://antigravity.google/terms/` | fetched 2026-12-24 |
| `google-antigravity/antigravity-cli` (changelog and examples only, no CLI source) | `references/antigravity-cli` | `d7c413c`, 2026-12-24 |
| `google-antigravity/antigravity-sdk-python` | `references/antigravity-sdk-python` | `97c5c53`, 2026-11-18 |
| `agentclientprotocol/agent-client-protocol` | `references/agent-client-protocol` | `aa4aba3`, 2026-12-24 |
| Pi docs and compiled code | `/opt/homebrew/lib/node_modules/@earendil-works/pi-coding-agent/` | installed 1.11.0 |
| `openai/codex` | `references/codex` | tag `rust-v0.179.0`, `def35dc` |
| Codex docs | `https://learn.chatgpt.com/docs/{app-server,non-interactive-mode,codex-sdk,auth}.md`, `https://developers.openai.com/siwc/…` | fetched 2026-12-24 |
| Codex protocol schema | generated from the installed binary with `codex app-server generate-json-schema` | 0.179.0 |
| T3 Code and Orca (pointer only) | `references/t3code` `fa1b6d7`, `references/orca` `bcf5e20` | 2026-12-24 |

`references/` is the gitignored folder in the main checkout.

## Comparison: the Claude Code contract against the three

| Contract item | Antigravity (`agy acp`) | Pi (`pi --mode rpc`) | Codex (`codex app-server`) |
|---|---|---|---|
| Streamed text | Yes | Yes | Yes |
| Streamed thinking | Yes at higher effort; none seen at low | Yes, for models that return it | Defined; the probe got reasoning items with empty text |
| Tool calls with results | `tool_call`, `tool_call_update` | `tool_execution_start/update/end` | Typed *items* with `item/started`, `item/completed` |
| File edits | Old and new full text of the file | Unified patch in the tool result | `fileChange` item with per-file diff, plus a whole-turn diff |
| Permission requests | Yes | **Missing** unless an extension asks | Yes, separate request types for commands, files, extra access |
| Possible answers | Allow once, reject once (seen) | Whatever the extension asks | Accept, accept for session, decline, cancel, allow this command prefix |
| Interrupt | `session/cancel` | `abort` | `turn/interrupt` |
| Input during a turn | A second `session/prompt` steers | `steer` and `followUp` queues | `turn/steer` |
| Switch model | `session/set_config_option` | `set_model`, across vendors | Per turn on `turn/start`; vendor fixed per session |
| Resume stored session | List, load, resume, fork | Resume, fork, clone; **no list command** | List, read, resume, fork, revert |
| Usage: tokens | Per turn | Per message and per session, with cost | Per turn and per session |
| Usage: context window | Yes | Yes (`get_session_stats`) | Yes |
| Usage: account quota | Not in ACP events; `agy usage --output-format json` | **Missing** | Pushed and on request |
| Model asks the user a question | ACP form (`elicitation/create`) | Extension only | `item/tool/requestUserInput` (experimental) |
| Plan / to-do list | ACP has `plan` updates; none seen | **Missing** | `turn/plan/updated`; none seen |
| Subagents | Single tool call in the probe | **Missing** built in | `collabAgentToolCall`, `subAgentActivity` items; not probed |

**What each has that the list lacks**

- **Antigravity**: session fork, session titles pushed to the client, a command list for menus, pickers for model, thinking level and mode, a plan mode, audio, video and PDF input ([doc] ACP page).
- **Pi**: a session that is a tree with branches, two input queues, a direct "run this shell command" command, manual compaction, export to HTML, an extension dialog protocol, dollar cost on every message.
- **Codex**: a per-turn sandbox, a whole-turn diff, review mode, thread goals, history revert, account sign-in and rate-limit methods, a file system API, injection of history items, import of other agents' configuration and sessions, client-provided tools (experimental).

### Where a contract shaped only by Claude Code would not fit

All **[inference]** from the sections below.

1. **A permission request may never arrive.** Pi runs tools without asking. A contract that assumes "the harness asks" needs either a DM Bench extension inside Pi or a statement that Pi has no prompts.
2. **A permission mode is not one value.** Codex has a sandbox level and an approval policy, set separately, and the sandbox changes what the model even tries.
3. **A permission answer may carry nothing but the choice.** Claude's SDK lets the driver change the tool input or send a denial message (`types.py:304-322`). ACP and Codex approval answers have no such field.
4. **A turn is not one request with one response.** Antigravity answers the first prompt request as soon as a second prompt steers it. Pi's `agent_end` can be followed by more work; only `agent_settled` is final.
5. **Edits have three shapes**: before/after full text (ACP), a patch string (Pi), per-file diffs with a change kind (Codex).
6. **Model switching can change more than the model.** Pi changed the thinking level by itself on switching. Codex cannot switch model vendor inside a thread.
7. **Reading history back differs**: replayed as events (ACP `session/load`), returned as entries (Pi), paged as turns and items (Codex).

## Route

| Harness | Main route | Other routes |
|---|---|---|
| Antigravity | `agy acp`, ACP version 1 over standard input and output | Headless `stream-json`; Antigravity SDK (Python); `agy --hub` web interface |
| Pi | `pi --mode rpc` | SDK (Node or Bun, in process); `--mode json` (one shot); community ACP adapter `pi-acp` |
| Codex | `codex app-server` | `codex exec --json`; Codex SDKs; ACP adapter `agentclientprotocol/codex-acp` |

### Antigravity

- **ACP** [doc, `https://antigravity.google/docs/ide/extensions/acp.md`]: the editor starts `agy acp`; "The agent, its tools, and your settings come from Antigravity CLI". The page names JetBrains, Android Studio and Zed. `--process-per-session` isolates each session in a worker. CLI 1.5.0 added `acp` to the command list (changelog line 1109).
- **[probe]** `initialize` returns `agentInfo` "Antigravity ACP Server 1.6.4" and the capabilities load, resume, list, fork, close, additional directories, images, audio, embedded context and HTTP MCP servers (`agy-acp-handshake.jsonl`). The client advertised ACP's file-reading and file-writing methods; the agent never called them and edited files on disk itself.
- **Headless mode** [doc, `…/docs/cli/headless.md`]: `--input-format stream-json --output-format stream-json` keeps one process for several turns. It emits `init`, `step_update`, `result`. It cannot answer permission requests or interrupt: a `control_request` message ends the session with an error ([probe] `agy-headless-stream.jsonl`, exit code 2).
- **SDK** [doc, `…/docs/sdk/authentication.md`, `…/docs/sdk/overview.md`]: `google-antigravity` 0.1.x, alpha. It runs a bundled `localharness` binary, not the installed CLI, and accepts only a Gemini API key, Google Cloud credentials or local models. It therefore does not use the user's Antigravity subscription [inference].
- **ACP protocol versions**: ACP v1 is current; [v2 is a preview](https://agentclientprotocol.com/protocol/v2/overview) since 2026-11-20 (`docs/updates.mdx`). Antigravity speaks v1 [probe].
- **Pointer**: T3 Code drives Antigravity with `agy acp` (`apps/server/src/provider/antigravityAuthSupport.ts:801`).

### Pi

- **RPC mode** [doc, `docs/rpc.md`]: commands on standard input, `response` records and events on standard output, plus a sub-protocol for extension dialogs. Records must be split on line feed only; the docs warn that Node's `readline` also splits on characters that are legal inside JSON strings.
- **SDK** [doc, `docs/sdk.md`]: in-process for Node or Bun. The docs recommend it, or the exported `RpcClient`, for TypeScript hosts.
- **pi-acp** (`svkozak/pi-acp`, npm 0.0.36) is listed on the ACP site. It is not from Pi's vendor and I did not probe it.
- **Pointer**: T3 Code uses RPC mode and loads its own Pi extension (`packages/provider-pi/src/server/mcpInjection.ts:281`).

### Codex

- **App server** [doc, `https://learn.chatgpt.com/docs/app-server.md`]: "the interface Codex uses to power rich clients (for example, the Codex VS Code extension)". JSON-RPC without the `jsonrpc` field. Standard input and output is the default; a Unix socket exists; WebSocket is "experimental and unsupported". `codex --help` labels `app-server` `[experimental]` [probe]. Some methods need `capabilities.experimentalApi`.
- The binary generates TypeScript types and a JSON Schema for its exact version. 0.179.0 defines 110 client requests, 88 server notifications and 10 server requests in the stable set [probe].
- **`codex exec --json`** [doc, non-interactive mode]: one turn per process, events without text deltas. It "immediately rejects approval requests" ([probe] `codex-exec-resume.stderr`).
- **SDKs**: the TypeScript SDK wraps `codex exec` (`sdk/typescript/src/exec.ts:95`); the Python SDK's types come from the app-server schema (`sdk/python/src/openai_codex/generated/`).
- `codex mcp-server` has been removed [doc, Codex SDK page].
- **Pointer**: T3 Code and Orca both start `codex app-server`.

## Event stream

### Antigravity (ACP)

Seen in the probes: `agent_message_chunk`, `agent_thought_chunk`, `user_message_chunk` (history replay), `tool_call`, `tool_call_update`, `usage_update`, `available_commands_update`, `config_option_update`, `current_mode_update`, `session_info_update`; server requests `session/request_permission` and `elicitation/create` [probe].

- A tool call has a `kind` (`read`, `edit`, `execute`, `other`), a title, file `locations`, raw input and output, and a status going `in_progress` → `pending` (waiting for permission) → `in_progress` → `completed` or `failed`.
- An edit's completion carries `{"type":"diff","path","oldText","newText"}` with the whole file text (`agy-acp-turns.jsonl`).
- Thinking appeared as `agent_thought_chunk` with Gemini Hydrogen at high effort (`agy-acp-sessions.jsonl`); at low effort thinking tokens were counted but no text arrived.
- `usage_update` gives context used and size; per-turn token counts are in Antigravity's own `_meta.antigravity.turnUsage` and in a `usage` field on the prompt response. The v1 schema defines no `usage` on that response (`schema/v1/schema.json`, `PromptResponse`), so reading it is Antigravity-specific [inference].
- **Subagents**: ACP defines child sessions (`subagent_update`). The probe advertised support and saw only one `invoke_subagent` tool call that completed at once, then the parent's reply (`agy-acp-subagent-steer.jsonl`). The changelog says subagent permission requests and questions are forwarded to the client (line 803).
- Not seen: `plan` updates, cost.
- Account quota is not an ACP event. The `/usage` slash command returns it as text inside the session, and `agy usage --output-format json` returns it as groups of buckets with `window`, `remaining_fraction` and `reset_time` [probe].

Headless `stream-json` differs: `step_update` records with `step_type` `user_input`, `agent_response` (with `text_delta`), `tool` (with `tool_info`), `checkpoint`, and a `result` with cumulative usage [doc and probe].

### Pi

[doc, `docs/json.md`; probe, `pi-rpc-turns.jsonl`, `pi-rpc-thinking.jsonl`]

- Run and turn: `agent_start`, `turn_start`, `turn_end`, `agent_end`, `agent_settled` (with `aborted`).
- Messages: `message_start`, `message_update`, `message_end`. An update carries `text_*`, `thinking_*` or `toolcall_*` start, delta and end. Deltas only; `message_end` is authoritative.
- Tools: `tool_execution_start`, `_update` (partial output), `_end` (with `isError`). Built-in tools are `read`, `bash`, `edit`, `write`. The edit result carries `diff` and `patch` strings.
- State: `queue_update`, `thinking_level_changed`, `session_info_changed`, `entry_appended`, `compaction_start/end`, `auto_retry_start/end`.
- Extensions: `extension_ui_request` (`select`, `confirm`, `input`, `editor`, `notify`, `setStatus`, `setWidget`, `setTitle`, `set_editor_text`). Custom terminal components do not work in RPC mode (`docs/rpc-extension-ui.md`, Limitations).
- The system prompt is streamed to the driver as a message with role `system` [probe].
- A provider failure arrives as an assistant message with `stopReason: "error"`, after the prompt command already answered `success: true` (`pi-rpc-expired-signin.jsonl`).
- No built-in counterpart to plan mode or subagents: "skips features like sub-agents and plan mode" (`README.md:19`). Extensions add them.

### Codex

[doc, app-server page, "Events"; probe, `codex-appserver-turns.jsonl`, `codex-appserver-resume.jsonl`]

- Turn: `turn/started`, `turn/completed` (status `completed`, `interrupted` or `failed`), `turn/diff/updated`, `turn/plan/updated`.
- Items, each with `item/started` and `item/completed`: `userMessage`, `agentMessage`, `reasoning`, `plan`, `commandExecution`, `fileChange`, `mcpToolCall`, `dynamicToolCall`, `collabAgentToolCall`, `subAgentActivity`, `webSearch`, `imageView`, `imageGeneration`, `contextCompaction`, review mode entry and exit.
- Deltas: agent message, reasoning summary and raw reasoning, command output, plan.
- Thread and account: `thread/status/changed` (includes `waitingOnApproval`), `thread/tokenUsage/updated`, `account/rateLimits/updated`, `hook/started`, `hook/completed`, `warning`, `model/rerouted`.
- An `agentMessage` has a `phase`: `commentary` or `final_answer`.
- In the probe, `reasoning` items arrived with empty `summary` and `content`, although `summary: "detailed"` was requested on one turn.
- The user's own hooks from `~/.codex/hooks.json` ran inside the app server and appeared as `hook/*` events.

## Input: prompts, interrupting, permissions, models

### Antigravity

- **Prompts**: `session/prompt` with content blocks. Text probed; images, audio, video, PDF and workspace files are documented.
- **Steering**: "Sending a prompt while a turn runs steers that turn" [doc]. [probe]: the first prompt request returned `end_turn` at once, and the running work continued under the second request.
- **Interrupt**: `session/cancel` killed a running `sleep 40`; the tool call turned `failed` and the turn ended with `cancelled` [probe].
- **Permissions**: modes `default`, `accept-edits`, `auto` (where the sandbox allows), `plan`. Allow/deny/ask rules in `settings.json` apply first. In `default` mode the probe was asked before an edit and before shell commands, not before reading a workspace file. Options offered: `allow` (`allow_once`) and `deny` (`reject_once`). After a denial the model received an instruction not to work around it.
- **Headless permissions**: no prompt exists. The docs say a tool needing approval is soft-denied, and that without an `agentMode` setting headless runs use `auto` mode where available. [probe]: with no `agentMode` set, `touch` ran without any approval. `--mode default` was rejected as unrecognised.
- **Model**: the session offers options `model`, `thought_level` and `mode`, changed with `session/set_config_option`; switching Gemini Helium → Gemini Carbon kept the history. The user's `settings.json` was not changed [probe]. The account's list included Gemini and Claude models.
- **Questions**: the model's `ask_question` tool became an ACP form with options and a free-text field [probe]. The probe client refused it, and the agent then wrote the question as text.

### Pi

- **Prompts**: `prompt` with optional images; `success` means accepted, not finished [doc].
- **Steering**: `steer` is delivered after the current tool calls, `follow_up` after the run; `queue_update` reports the queues [probe].
- **Interrupt**: `abort`; the running command ended with "Command aborted" and `agent_settled` had `aborted: true` [probe].
- **Permissions**: "it does not ask for approval before every tool call" (`docs/security.md:3`). An extension can block or ask. [probe]: a ten-line extension (`assets/…/probe/permission-gate.ts`) turned each `bash` call into an `extension_ui_request` of method `confirm`; answering no produced an error tool result, answering yes ran the command.
- **Project trust**: RPC mode cannot show the trust question. Without `--approve`/`--no-approve` or a saved decision, project resources are loaded only if the global default says `always` (`docs/security.md:75`).
- **Model**: `set_model` takes provider and model id. [probe]: one session switched between two OpenAI models and, later, from xAI back to OpenAI with the earlier history intact. The xAI turns themselves failed on an expired sign-in, so a live turn on a second vendor was not shown. Switching also changed the thinking level on its own (to `max`, this user's default), so a driver has to set it again. The change is written to the session, not to the user's settings (`dist/core/agent-session.js`, `setModel` persists only with `options.persist`; file unchanged [probe]).

### Codex

- **Prompts**: `turn/start` with text, image or local image input; also tool output, output schema, per-turn `cwd`.
- **Steering**: `turn/steer` with the id of the active turn [probe].
- **Interrupt**: `turn/interrupt`; the turn ended with status `interrupted` [probe].
- **Permissions** have two settings, per thread and per turn: the sandbox (`read-only`, `workspace-write`, `danger-full-access`) and the approval policy (the probes used `untrusted`). Server requests: `item/commandExecution/requestApproval`, `item/fileChange/requestApproval`, `item/permissions/requestApproval`, plus questions and MCP forms.
  - [probe]: under `untrusted` even `cat calc.py` asked. A sandboxed command that failed asked again with "retry without sandbox?". `availableDecisions` listed `accept`, the prefix rule and `cancel`, not `decline`; `decline` still worked and the item ended as `declined`.
  - [probe]: in `read-only`, the model first said it could not edit and did not try. Told to try, it produced a `fileChange` with a diff and an approval request.
- **Model**: `model/list` lists models and their effort levels (up to `ultra` and `persistent`). `turn/start` overrides apply to that turn and later ones. A thread stays with its model *provider*; resuming under another returns `modelProviderMismatch`, and `thread/fork` is the documented way to carry the history to the current provider [doc].
- **Side effect to know about** [doc, source; deliberately not triggered]: `thread/start` with a `cwd` in a Git checkout (or a folder with a project marker or `.codex/`), no earlier trust decision and write access **saves that folder as trusted in the user's `~/.codex/config.toml`** (`app-server/src/request_processors/thread_processor.rs:1663-1685`, `app-server/README.md:396-401`). The probes used a folder without Git and `read-only`, and the file stayed unchanged.

## Sessions

| | Antigravity | Pi | Codex |
|---|---|---|---|
| Store | `~/.gemini/antigravity-cli/conversations/<id>.db` | `~/.pi/agent/sessions/--<folder>--/<time>_<id>.jsonl` | `~/.codex/sessions/<y>/<m>/<d>/rollout-…jsonl` plus SQLite files in `~/.codex` |
| Format | SQLite; step contents are binary | JSONL, version 3, tree with `id`/`parentId` | JSONL records; SQLite index and history |
| Format documented | Database: no. A text `transcript.jsonl` is named in the hooks docs | Yes (`docs/session-format.md`) | I found no format specification |
| List | `session/list`, filter by folder | **No RPC command**; SDK `SessionManager.list` or read the folder | `thread/list` |
| Read history | `session/load` replays it | `get_messages`, `get_entries`, `get_tree` | `thread/turns/list`, `thread/items/list` |
| Resume | `session/load`, `session/resume` (no replay) | `--session <id>`, `switch_session` | `thread/resume` |
| Branch | `session/fork` | `fork`, `clone` | `thread/fork`, `thread/revert` |

- **Antigravity** [probe]: a session made over ACP was listed by `session/list` and by `agy conversations list`, and was resumed by id from headless mode. A readable transcript sits in `~/.gemini/antigravity-cli/brain/<id>/.system_generated/logs/transcript.jsonl`. Conversations of the Antigravity app and IDE are not listed by ACP and fail to load [doc]. Headless runs stay out of `session/list` until resumed (changelog line 10).
- **Pi** [probe]: a session created over RPC was reopened by a new process with `--session <id>`; model and history came back.
- **Codex** [probe]: a new app-server process listed, resumed and forked the thread; `codex exec resume` also continued it, warning that the model differed from the recorded one.

**Putting another harness's history in** (matters for switching harness inside a DM Bench Session):

- Codex has `thread/inject_items`, which appends raw model-API items to a thread [doc]. `thread/resume` also has a `history` field marked "[UNSTABLE] FOR CODEX CLOUD - DO NOT USE" (`app-server-protocol/src/protocol/v2/thread.rs:421-426`). `externalAgentConfig/import` accepts a `SESSIONS` item type for migrating from another agent [doc].
- Pi's session format is documented, and the SDK says to "restore external history by constructing the session with a manager containing those entries" (`docs/sdk.md:40`).
- For Antigravity I found no way in either route other than sending the history as a prompt.

## Sign-in

| Route | What it used | How shown |
|---|---|---|
| `agy acp`, headless | The CLI's cached Google sign-in; no `authenticate` call was needed | [probe] turns ran, `session/new` reported the account's plan tier and `/usage` its quota |
| Antigravity SDK | API key or Google Cloud only | [doc] |
| `pi --mode rpc` | Pi's own store `~/.pi/agent/auth.json`, not the sign-ins of the other harnesses | [probe] ran on the stored ChatGPT sign-in; [doc] `docs/subscriptions.md` |
| `codex app-server`, `codex exec` | The existing `codex login` | [probe] `account/read` reported mode `chatgpt`; turns counted against the plan's rate limits |

**Antigravity terms** ([doc] `https://antigravity.google/terms/`): forbidden is "using entitlements or credentials (such as OAuth tokens) provided by the Antigravity service directly within third-party software", bypassing the runtime, and pooling entitlements across users. Explicitly permitted: "running the unmodified Antigravity harness through its supported interfaces—such as wrapping it with a third-party user interface (e.g., via agent client protocol), calling it as a tool or subagent from another harness, using the Antigravity CLI in headless mode".

**Codex terms** ([doc] app-server page, "Auth endpoints"): "If you've built a local or open-source application using Codex app-server authentication, you can continue using it, though we recommend migrating to Sign in with ChatGPT … App-server authentication has never been permitted for commercial or hosted services."

- *Sign in with ChatGPT* is a separate OAuth flow in which the app registers itself and passes its own access token to the app server. Its plan-usage pages are for "open-source and locally hosted apps"; paid or remotely hosted apps are pointed to an interest form (<https://developers.openai.com/siwc/token-sharing-open-source.md>).
- OpenAI asks integrations to set `clientInfo.name`, and new enterprise integrations to get added to a known-clients list [doc].
- Whether driving a Codex that the user already signed in with `codex login` counts as "app-server authentication" is not stated.

**Pi** [doc, `docs/subscriptions.md`]: plan sign-ins exist for ChatGPT, Google AI Ultra, Kimi, Meta, xAI and others, and several plans by API key. The Google AI Ultra sign-in ends after 7 days and runs under Google's Unpaid Services terms, which allow logging and review of prompts. Anthropic is not in the table; the interactive interface warns that an Anthropic subscription sign-in "draws from extra usage and is billed per token, not your Claude plan limits" (`dist/modes/interactive/interactive-mode.js:173`). The warning belongs to the terminal interface; the RPC types define no such record and no sign-in command [inference from `dist/modes/rpc/rpc-types.d.ts`], so sign-in happens in Pi's own `/login` or through the SDK.

## Could not verify

Antigravity:

- Image, audio, video and PDF input, client-supplied MCP servers, and plan mode behaviour over ACP (all documented, not probed).
- Whether subagent events look different with other subagent types, or with another client capability set.
- Whether any "allow always" answer exists in some situation.
- Whether an ACP session opens in the terminal interface's `/resume`, and what happens when two processes hold one conversation.
- How the terms treat a DM Bench shared with other users or an organisation.

Pi:

- Behaviour with the user's own extensions, skills and packages loaded. Probes ran with `--no-extensions`, and extensions can change tools, events and sign-in.
- Anthropic and Google AI Ultra sign-ins over RPC, and a live turn after switching to a second model vendor.
- Images, MCP, compaction and retry events, the `pi-acp` adapter, and opening an RPC session in the terminal interface.
- The stored xAI sign-in on this machine is no longer valid ("Invalid or unknown refresh token"), so xAI was not exercised.

Codex:

- Reasoning text, plan updates and subagent items (none produced; the subagent request answered that the spawn tool was unavailable).
- `requestUserInput`, MCP forms, permission-grant requests, images, the socket and WebSocket transports, the `codex-acp` adapter.
- The project-trust write described above (read in source, not triggered).
- Opening an app-server thread in the terminal interface.

GitHub Copilot: left out at Daniel's request.

## Facts the waiting decisions should weigh

**Harness contract**

- A common protocol does not cover the three. Antigravity speaks ACP itself; Pi and Codex reach ACP only through adapters maintained outside their vendors (`pi-acp` by an individual, `codex-acp` by the ACP organisation). Their native protocols carry things ACP v1 has no field for, such as Codex's sandbox and Pi's tree.
- Antigravity already relies on non-standard `_meta` fields for per-turn usage and plan tier.
- Capabilities differ enough that "not available on this Harness" is a normal state: no quota and no permissions on Pi, no visible subagents on Antigravity.
- All three change quickly. Antigravity updated itself during this research, Codex labels the app server experimental, and ACP v2 is in preview. Codex can generate types from the installed binary.

**Session record**

- No harness can be the record for another: the three stores share no format.
- All three let a driver read history back through the route, so DM Bench can keep its own copy from the event stream. Writing history *into* a harness is supported unevenly (see above).
- Thinking is partly opaque: Codex's session file holds reasoning as `encrypted_content`, and Pi's messages carry a provider `thinkingSignature` [probe]. Another model vendor presumably cannot read either [inference].
- Sessions are also reachable from each harness's own interfaces, so the store can change without DM Bench.

**Technology stack**

- All three routes are a subprocess plus JSON lines, usable from any language. ACP has official libraries for TypeScript, Rust, Python, Java and Kotlin.
- The in-process SDKs are tied to one runtime each: Pi to Node or Bun, Antigravity to Python (and to an API key). Codex has TypeScript and Python SDKs.
- A TypeScript host can use Pi's exported `RpcClient` and Codex's generated types.

**Terms and product scope**

- DM Bench's vision includes sharing with users and organisations. OpenAI's sentence on commercial and hosted services, and Google's on pooling entitlements, bear directly on that.
- Running a harness can change the user's configuration (Codex project trust) or its version (Antigravity auto-update). Whether DM Bench allows either is open.

## Probe record

- Every harness run went through Herdr, in a tab named `research-harnesses`, on throwaway projects under `/tmp/dmbench-probes/other-harnesses-control/`.
- The probe clients, plans and the redaction script are in [`assets/other-harnesses-control/probe/`](assets/other-harnesses-control/probe/).
- Harness settings files were unchanged afterwards. The probes added session files to each harness's store, and the Antigravity binary updated itself as noted above.

**Removed or replaced in the captured streams** before committing: email address, user, account and installation ids, machine name, home folder path (now `$HOME`), plan type and tier, quota percentages, reset times and credit balance, Pi's system prompt sections, lists of commands and skills, MCP server names, hook details (only event name and status kept), opaque reasoning signatures, instruction file paths. The conversation list keeps only the probe's rows. The raw Antigravity database, transcript and Codex session files are not committed.
