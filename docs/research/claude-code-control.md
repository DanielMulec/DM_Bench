# What Claude Code exposes for control without a terminal

Research for [issue #2](https://github.com/DanielMulec/DM_Bench/issues/2). Done on 24 December 2026 on macOS (Apple silicon).

## Short answer

Claude Code can be driven completely by another program: run the binary with `-p` and line-delimited JSON on stdin and stdout, or use the Agent SDK (TypeScript or Python), which starts a Claude Code binary and speaks that same protocol.
Text, thinking, token streaming, tool calls, file diffs, permission requests, questions, todo lists, subagents, workflows, usage limits, interrupt, model and permission-mode switching, resume and fork all worked in probes.
Sessions move both ways between program and terminal by session ID, but the terminal's session picker hides program-created ones.
Lost compared with the terminal: several terminal-only commands, agent teams, waiting out a usage limit, and a documented stable session-file format.
Every route used the signed-in Claude subscription, except `--bare`.
Anthropic's texts say third parties may not offer claude.ai login or route requests through users' plan credentials; they also say a user may sign in to the unmodified Claude Code binary, including where a platform hosts it. No text found names a local GUI that starts the user's own Claude Code.

## How to read this

- **Source** marks what a document, type definition or published source code states.
- **Probe** marks what a run on this machine showed. Raw streams are in [`assets/claude-code-control/streams/`](assets/claude-code-control/streams/), the scripts that produced them in [`probe-scripts/`](assets/claude-code-control/probe-scripts/).
- **Inference** marks what I conclude from the two. It can be wrong where the sources are.

A *turn* is one prompt and everything the Model does until it stops. *Headless mode* is Claude Code's `-p` (print) flag: no terminal interface. A *control request* is a JSON message that asks for something outside the conversation (interrupt, switch Model, answer a permission prompt). A *subagent* is a second agent the Model starts for a side task.

### Versions inspected

| Item | Version | Where it came from |
| - | - | - |
| Claude Code (installed) | 2.1.358 | `claude --version`, `~/.local/bin/claude` |
| `@anthropic-ai/claude-agent-sdk` (TypeScript) | 0.3.358, bundles Claude Code 2.1.358 (`package.json` field `claudeCodeVersion`) | npm |
| `claude-agent-sdk` (Python) | 0.2.205, bundles Claude Code 2.1.358 (`_cli_version.py`) | PyPI |
| `anthropics/claude-agent-sdk-python` source | commit `6194733ee06e0a032d1c34afaafe0363d23aeb1e` (24 Dec 2026) | shallow clone in `references/claude-agent-sdk-python` |
| T3 Code (for comparison) | commit `fa1b6d7f`, uses SDK 0.3.326 | `references/t3code` |
| Orca (for comparison) | commit `bcf5e20a`, uses SDK 0.3.346 | `references/orca` |
| `@agentclientprotocol/claude-agent-acp` | 0.119.2 (metadata only) | `npm view` |

The TypeScript SDK's source is not published: `anthropics/claude-agent-sdk-typescript` holds a changelog and examples only. Its type definitions (`sdk.d.ts`, `sdk-tools.d.ts` in the npm package) are the strongest source for event shapes. Line numbers below refer to version 0.3.358.

## Routes

| Route | What it is | Full conversation control? | Notes |
| - | - | - | - |
| Headless CLI, one shot | `claude -p "prompt"`, output as `text`, `json` or `stream-json` | No: one prompt per process (resume with `--resume`) | Documented: [headless](https://code.claude.com/docs/en/headless) |
| Headless CLI, streamed both ways | `claude -p --input-format stream-json --output-format stream-json --verbose` | Yes | Messages are documented; the control protocol on top of them is not (see below) |
| Agent SDK, TypeScript | `query()` returns an async stream of typed messages plus control methods | Yes | The richest documented surface: [reference](https://code.claude.com/docs/en/agent-sdk/typescript) |
| Agent SDK, Python | `query()` and `ClaudeSDKClient` | Yes, with fewer methods | [reference](https://code.claude.com/docs/en/agent-sdk/python) |
| Agent Client Protocol adapter | Third-party npm package `claude-agent-acp` | Whatever it maps | It is a wrapper over the TypeScript SDK (its `package.json` depends on SDK 0.3.355). Not probed |
| Remote Control | `claude remote-control`, or `/remote-control` in a terminal session | Only from claude.ai/code and the Claude apps | [docs](https://code.claude.com/docs/en/remote-control): needs a claude.ai subscription, API keys not supported. Not an API for other programs |
| Background sessions | `claude --bg`, `claude agents --json`, `attach`, `logs` | No event stream | `claude logs` prints "recent terminal output" (`--help`). `agents --json` lists sessions |
| Claude Code as an MCP server | `claude mcp serve` | No | [docs](https://code.claude.com/docs/en/mcp): offers Claude Code's tools to another program; it does not run a session |
| Hooks in a terminal session | Commands Claude Code runs on lifecycle events | Observe and gate only | Needs a terminal process, so it does not fit a no-terminal app |

The TypeScript package also exports `/bridge`, `/browser` and `loadRemoteControlHost()`, all marked alpha and tied to Anthropic-hosted sessions (`bridge.d.ts`; `sdk.d.ts:1433-1438`). I did not probe them.

### How the SDK and the CLI relate

- **Source**: "A library that runs the Claude Code binary" ([SDK overview](https://code.claude.com/docs/en/agent-sdk/overview)). The TypeScript SDK "bundles a native Claude Code binary for your platform as an optional dependency"; `pathToClaudeCodeExecutable` points it at another one ([reference](https://code.claude.com/docs/en/agent-sdk/typescript)). The Python SDK looks for its bundled binary first, then `claude` on `PATH` (`_internal/transport/subprocess_cli.py:650-720`), and `cli_path` overrides both.
- **Source**: the Python SDK builds an ordinary command line, `claude --output-format stream-json --verbose … --input-format stream-json`, and when a permission callback is set adds `--permission-prompt-tool stdio` (`subprocess_cli.py:939-1212`, `_internal/permissions.py:25-47`).
- **Probe**: the TypeScript SDK works with its bundled binary and with the installed one. The two 2.1.358 binaries are both signed by Anthropic (same team identifier) but are not byte-identical (the SDK ships a plain executable, the installer an app bundle).
- **Source**: T3 Code and Orca both use the TypeScript SDK and pass the user's installed `claude` as `pathToClaudeCodeExecutable` (`apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:3081-3083`; `src/main/bots/bot-tools-claude-check.ts:46`).
- **Inference**: there is one protocol. The SDK is a typed client for it. A program in a language without an SDK can speak it directly, at the price of tracking an interface Anthropic documents mostly through the SDK.

### The control protocol under the streamed CLI

- **Source**: the SDK type file describes stdout as one `StdoutMessage` per line: conversation messages plus `control_request`, `control_response`, cancel and keep-alive (`sdk.d.ts:11758-11760`). The control request subtypes are listed at `sdk.d.ts:6238` (41, among them `initialize`, `interrupt`, `can_use_tool`, `set_model`, `set_permission_mode`, `list_models`, `get_usage`, `get_settings`, `apply_flag_settings`, `rewind_files`, `mcp_status`). Most of these types are declared but not exported. The documentation mentions "a client that drives the CLI's control protocol directly" but publishes no specification of it.
- **Probe**: hand-written JSON over stdin worked for all the control requests used here ([`drive.py`](assets/claude-code-control/probe-scripts/drive.py)). Without `--permission-prompt-tool stdio` (a value the documentation does not list), no `can_use_tool` request arrived and a command that needed approval was blocked (`headless-no-prompt-tool.jsonl`).

## Event stream

Captured with headless CLI (`headless-*.jsonl`), the TypeScript SDK (`sdk-*.jsonl`) and the Python SDK (`python-sdk.jsonl`). In the headless and TypeScript files each line is `{"dir": "in"|"out"|"err"|"note", "msg": …}`; `in` is what the program wrote, `out` what Claude Code wrote. The Python file holds the SDK's parsed objects, not wire lines.

| What the UI needs | Events that carry it |
| - | - |
| Session start, available tools, commands, Model, mode | `system/init` (sent again at the start of every turn) and the `initialize` response |
| Text and thinking, token by token | `stream_event` with `text_delta`, `thinking_delta` (needs `--include-partial-messages`) |
| Complete text, thinking, tool call | `assistant`, one content block per event; blocks of one reply share `message.id` |
| Tool result, file diff, todo state | `user` with `tool_result` blocks, plus structured `tool_use_result` |
| Permission request, question, plan approval | `control_request/can_use_tool`, answered with a `control_response` |
| Todo list | tool calls `TaskCreate`, `TaskUpdate` (or `TodoWrite`) and their results |
| Subagents, background commands, workflows | `system/task_*`, `background_tasks_changed`, messages with `parent_tool_use_id` |
| Usage, cost, limits | `result`, `rate_limit_event`, control requests `get_usage` and `get_context_usage` |

The `SDKMessage` type is a union of 40 members (`sdk.d.ts:6644`). Those not seen in any probe include `compact_boundary`, `api_retry`, `tool_progress`, `auth_status`, `permission_denied`, `session_state_changed`, `commands_changed`, `prompt_suggestion`, `tool_use_summary`, `plugin_install` and `conversation_reset`. The Python SDK turns only part of this into its own classes and drops unknown top-level types with a debug log (`_internal/message_parser.py:397-401`).

### One example per event type

Examples are shortened: `…` marks cut text or list items, and `uuid`, `session_id` and timestamps are left out. Each line comes from the named stream.

**Session and status** (`headless-session.jsonl`)

```jsonl
{"type":"system","subtype":"init","cwd":"/private/tmp/dmbench-probes/claude-code-control/project","tools":["Task","AskUserQuestion","…"],"mcp_servers":[{"name":"mini","status":"connected","source":"dynamic"}],"model":"claude-haiku-5-5","permissionMode":"default","slash_commands":["greet","compact","…"],"apiKeySource":"none","claude_code_version":"2.1.358","agents":["claude","Explore","…"],"skills":["greet","deep-research","…"],"capabilities":["interrupt_receipt_v1","interrupt_cancel_queued_v1","…"]}
{"type":"system","subtype":"status","permissionMode":"acceptEdits"}
{"type":"system","subtype":"thinking_tokens","estimated_tokens":5,"estimated_tokens_delta":5}
{"type":"user","message":{"role":"user","content":"Think carefully before answering: a bat and a ball cost 1…"},"isReplay":true}
```

The last line is an echo of the program's own prompt (`--replay-user-messages`).

**Partial output** (`headless-session.jsonl`)

```jsonl
{"type":"stream_event","event":{"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"The "}},"api_message_id":"msg_011CiLQ9NekBgXba7b9Sjw6c"}
{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"I'm checking the bat"}},"thinking_display":"summarized","api_message_id":"msg_011CiLQ9NekBgXba7b9Sjw6c"}
{"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{\"command\": \"ls"}},"api_message_id":"msg_011CiLQ9Z262u81ULvX1NWdv"}
```

`stream_event.event` is a raw Claude API streaming event (`message_start`, `content_block_start/delta/stop`, `message_delta`, `message_stop`). Tool inputs stream too.

**Complete blocks** (`headless-session.jsonl`)

```jsonl
{"type":"assistant","message":{"id":"msg_011CiLQ9NekBgXba7b9Sjw6c","role":"assistant","content":[{"type":"thinking","thinking":"I'm checking the bat and ball problem: if the ball costs …","signature":"<thinking-signature>"}]},"thinking_duration_ms":1089,"thinking_display":"summarized"}
{"type":"assistant","message":{"id":"msg_011CiLQ9NekBgXba7b9Sjw6c","role":"assistant","content":[{"type":"text","text":"The ball costs $0.05, since the bat is $1.05 and $1.05 + …"}],"usage":{"input_tokens":2,"output_tokens":3}}}
{"type":"assistant","message":{"id":"msg_011CiLQ9Z262u81ULvX1NWdv","role":"assistant","content":[{"type":"tool_use","id":"toolu_01CxZ5uWKSNZgj9PAYVoNxLV","name":"Bash","input":{"command":"ls","description":"List files in current directory"}}]}}
```

The `usage` on an `assistant` event is not final (3 output tokens here; the `result` of the same turn says 118). Thinking text arrived as a summary because the probe asked for `--thinking-display summarized`.

**Tool results and file edits** (`headless-session.jsonl`)

```jsonl
{"type":"user","message":{"role":"user","content":[{"tool_use_id":"toolu_01CxZ5uWKSNZgj9PAYVoNxLV","type":"tool_result","content":"hello.txt","is_error":false}]},"tool_use_result":{"stdout":"hello.txt","stderr":"","interrupted":false},"tool_result_meta":[{"id":"toolu_01CxZ5uWKSNZgj9PAYVoNxLV","permission_decision":{"decision":"accept","source":"config"}}]}
{"type":"user","message":{"role":"user","content":[{"tool_use_id":"toolu_01VTEPXeZijawoQ3Fw6HWMmX","type":"tool_result","content":"The file …"}]},"tool_use_result":{"filePath":"…/project/hello.txt","oldString":"hello world","newString":"hello there","originalFile":"hello world\nsecond line\n","structuredPatch":[{"oldStart":1,"oldLines":2,"newStart":1,"newLines":2,"lines":["-hello world","+hello there","…"]}],"userModified":false,"replaceAll":false}}
```

A file edit therefore arrives with the original content and a ready-made patch. Shapes per tool are typed in `sdk-tools.d.ts`.

**Permission requests** (`headless-session.jsonl`)

```jsonl
{"type":"control_request","request_id":"48800de7-d791-48f1-b526-959a65823fce","request":{"subtype":"can_use_tool","tool_name":"Edit","display_name":"Edit","input":{"file_path":"…/project/hello.txt","old_string":"hello world","new_string":"hello there","replace_all":false},"description":"hello.txt","permission_suggestions":[{"type":"setMode","mode":"acceptEdits","destination":"session"}],"tool_use_id":"toolu_01VTEPXeZijawoQ3Fw6HWMmX"}}
{"type":"control_response","response":{"subtype":"success","request_id":"8054965e-91c3-4e5a-a138-544d53d67b1e","response":{"behavior":"deny","message":"The user declined this command. Do not retry it."}}}
```

The second line is what the program sent back. `permission_suggestions` are ready-made "always allow" choices; returning one as `updatedPermissions` applied it (the second `touch` ran without asking, `headless-resume.jsonl`).

**Todo list** (`headless-session.jsonl`)

```jsonl
{"type":"assistant","message":{"content":[{"type":"tool_use","id":"toolu_01Mh7C6uGTvCagprZ7RG7fzi","name":"TaskCreate","input":{"subject":"Read hello.txt","description":"Read the contents of hello.txt in the project directory"}}]}}
{"type":"user","message":{"content":[{"tool_use_id":"toolu_011DGUfpV2qEw9BxcvLx9yRf","type":"tool_result","content":"Updated task #1 status"}]},"tool_use_result":{"success":true,"taskId":"1","updatedFields":["status"],"statusChange":{"from":"pending","to":"in_progress"}}}
```

- **Source**: these tools are on by default only for Claude Opus 4.7, Sonnet 4.6, Haiku 4.5 and earlier; newer Models "track multi-step work without a written todo list" unless opted in with `CLAUDE_CODE_ENABLE_TODO_TOOLS=1` or by naming the tools ([todo tracking](https://code.claude.com/docs/en/agent-sdk/todo-tracking)). The probe set that variable.

**Subagents and background tasks** (`headless-session.jsonl`, last line from `headless-resume.jsonl`)

```jsonl
{"type":"system","subtype":"task_started","task_id":"ae43575edc43e2017","tool_use_id":"toolu_01BvppLMTMhirQyURuR5YqP1","description":"Count lines in hello.txt","subagent_type":"Explore","is_backgrounded":false,"spawn_depth":1,"task_type":"local_agent"}
{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Bash","input":{"command":"wc -l …"}}]},"parent_tool_use_id":"toolu_01BvppLMTMhirQyURuR5YqP1","agent_id":"ae43575edc43e2017","subagent_type":"Explore","task_description":"Count lines in hello.txt"}
{"type":"system","subtype":"task_progress","task_id":"ae43575edc43e2017","description":"Running Count newline characters in hello.txt","usage":{"total_tokens":10312,"tool_uses":1,"duration_ms":2310},"last_tool_name":"Bash"}
{"type":"system","subtype":"task_updated","task_id":"ae43575edc43e2017","patch":{"status":"completed","end_time":1798108441065}}
{"type":"system","subtype":"task_notification","task_id":"ae43575edc43e2017","status":"completed","summary":"2\n\nI ran `wc -l` on the file, …","usage":{"total_tokens":10680,"tool_uses":1,"duration_ms":3181}}
{"type":"system","subtype":"background_tasks_changed","tasks":[{"task_id":"ac40118c0a3d214a4","task_type":"local_agent","subagent_type":"Explore","description":"Count lines in hello.txt"}]}
```

- **Probe**: a background subagent or workflow finishes after the turn's `result`. Claude Code then starts a new turn by itself and sends a second `result` whose `origin.kind` is `task-notification`. A program must accept turns it did not ask for, and `result` does not mean "nothing more is coming".
- **Probe**: a workflow reports per-agent progress in `task_progress.workflow_progress` (phase, label, Model, state).

**Hooks** (`headless-session.jsonl`, with `--include-hook-events`)

```jsonl
{"type":"system","subtype":"hook_started","hook_id":"98a2691e-cce4-4a0a-8d01-53e70c6a856d","hook_name":"PreToolUse:Bash","hook_event":"PreToolUse"}
{"type":"system","subtype":"hook_response","hook_id":"98a2691e-cce4-4a0a-8d01-53e70c6a856d","hook_name":"PreToolUse:Bash","hook_event":"PreToolUse","stdout":"{\"systemMessage\":\"project PreToolUse hook ran\"}\n","exit_code":0,"outcome":"success"}
{"type":"system","subtype":"informational","content":"PreToolUse:Bash says: project PreToolUse hook ran","level":"notice"}
```

**Usage, limits and the end of a turn** (`headless-session.jsonl`; percentages and reset times are placeholders)

```jsonl
{"type":"rate_limit_event","rate_limit_info":{"status":"allowed","resetsAt":2000000000,"rateLimitType":"seven_day","overageStatus":"rejected","isUsingOverage":false,"unifiedWindows":{"seven_day":{"utilization":0.11,"resetsAt":2000000000,"status":"allowed"}}}}
{"type":"result","subtype":"success","is_error":false,"terminal_reason":"completed","stop_reason":"end_turn","num_turns":1,"result":"The ball costs $0.05, …","total_cost_usd":0.00129276,"usage":{"input_tokens":2,"output_tokens":118,"cache_read_input_tokens":16436,"cache_creation_input_tokens":5346},"modelUsage":{"claude-haiku-5-5":{"inputTokens":2,"outputTokens":118,"costUSD":0.00129276,"contextWindow":1000000}}}
```

- **Probe**: `usage` counts the turn; `total_cost_usd` and `modelUsage` are running totals for the Session and were carried over into the resumed process.
- **Source**: these cost figures are "client-side estimates, not authoritative billing data" ([cost tracking](https://code.claude.com/docs/en/agent-sdk/cost-tracking)).

**Interrupt** (`headless-session.jsonl`)

```jsonl
{"type":"user","message":{"role":"user","content":[{"type":"text","text":"[Request interrupted by user]"}]}}
{"type":"result","subtype":"error_during_execution","is_error":true,"terminal_reason":"aborted_streaming"}
```

The half-written reply also arrives as an `assistant` event marked `aborted`. The next prompt in the same process knew where it had stopped.

## Input

| Action | Headless CLI | TypeScript SDK | Python SDK | Probe |
| - | - | - | - | - |
| Send a prompt | `{"type":"user",…}` line | `prompt` string or async iterable | `query()` | worked |
| Send an image | base64 `image` content block in the same line | same message shape | same | worked (headless): a red square was named "Red" |
| Send while a turn runs | another `user` line | yield another message | `query()` again | worked (headless): the extra instruction was folded into the running turn |
| Interrupt | control `interrupt` | `interrupt()` | `interrupt()` | worked; reply is `{"still_queued":[]}` |
| Answer permission or question | `control_response` | `canUseTool` callback | `can_use_tool` callback | allow, deny with message, remember rule |
| Switch Model | control `set_model` | `setModel()` | `set_model()` | worked, context kept |
| Switch permission mode | control `set_permission_mode` | `setPermissionMode()` | `set_permission_mode()` | `acceptEdits`, `plan`, `default` |
| Change effort or ultracode | control `apply_flag_settings` | `applyFlagSettings()` | no method | worked (headless) |

Notes:

- **Source**: permission modes are `default`, `acceptEdits`, `bypassPermissions`, `plan`, `dontAsk`, `auto` (`sdk.d.ts:2950`). `bypassPermissions` needs an explicit opt-in flag.
- **Source**: `--permission-prompts none` denies anything that would prompt; the default `host` sends prompts to the program ([headless](https://code.claude.com/docs/en/headless)).
- **Probe**: `AskUserQuestion` (the Model asking multiple-choice questions) arrives as `can_use_tool` with `requires_user_interaction: true`; the program answers by allowing it with an added `answers` map.
- **Probe**: plan approval (`ExitPlanMode`) arrives the same way, with the plan as Markdown in `input.plan` and the path of the plan file Claude Code wrote under `~/.claude/plans/`.
- **Source**: MCP servers can ask the user for input ("elicitation"); the SDK offers `onElicitation` (`sdk.d.ts:2083`). Not probed.

## Sessions

### Where and what

- **Source**: transcripts are JSONL files at `~/.claude/projects/<project>/<session-id>.jsonl`, `<project>` being the working directory with non-alphanumeric characters replaced by `-`. `CLAUDE_CONFIG_DIR` moves them ([sessions](https://code.claude.com/docs/en/sessions)).
- **Source**: "The entry format is internal to Claude Code and changes between versions, so scripts that parse these files directly can break on any release." (same page, fetched 24 Dec 2026).
- **Source**: transcripts older than `cleanupPeriodDays` are deleted; the default is 30 days ([`.claude` directory](https://code.claude.com/docs/en/claude-directory)).
- **Probe**: subagent transcripts, workflow scripts and workflow journals sit in a sibling folder `<session-id>/subagents/` and `<session-id>/workflows/`.
- **Probe**: each line has a `type`. One example of every record kind seen is in [`session-file-records.jsonl`](assets/claude-code-control/session-file-records.jsonl). The main ones:

| Record | Holds |
| - | - |
| `user`, `assistant`, `system`, `attachment` | The conversation, linked by `uuid` and `parentUuid`; `isSidechain` marks side branches; `entrypoint` records who wrote it (`cli`, `sdk-cli`, `sdk-ts`) |
| `queue-operation`, `last-prompt`, `ai-title`, `custom-title` | Prompt queue and titles |
| `mode`, `permission-mode`, `cost-state`, `file-history-snapshot` | State restored on resume, checkpoints |
| `derived-from` | Which Session a fork came from |
| `session-owner`, `attachment/credential_org`, `attachment/session_context` | **Account ID, organisation ID and the user's email address** |
| `api-request*`, `attachment/prompt_snapshot` | What was sent to the API, including the system prompt; a Session with a single short prompt was already about 190 KB |

### Reading them from a program

- **Source**: the SDKs offer `listSessions`, `getSessionMessages`, `getSessionInfo`, `listSubagents`, `renameSession`, `tagSession`, `deleteSession`, `forkSession` (TypeScript) and Python equivalents, so a program need not parse files ([SDK sessions](https://code.claude.com/docs/en/agent-sdk/sessions)).
- **Probe**: `listSessions`, `getSessionInfo`, `getSessionMessages` (returns only `user` and `assistant` entries) and `forkSession` worked (`sdk-session.jsonl`).
- **Source**: a `SessionStore` adapter mirrors transcripts into your own storage and can resume from it; the local file is still written and "Mirror writes are best-effort" ([session storage](https://code.claude.com/docs/en/agent-sdk/session-storage)). Not probed.
- **Source**: `persistSession: false` or `--no-session-persistence` writes no transcript; such a Session cannot be resumed.

### Resume, fork, and crossing between program and terminal

| Test | Result (probe) |
| - | - |
| Headless Session resumed headless (`--resume <id>`) | Same ID, history and cost kept |
| Headless Session resumed in the terminal | Opened by ID, full history rendered ([capture](assets/claude-code-control/terminal/terminal-resume-of-headless-session.txt)) |
| Terminal Session resumed headless | Same ID; the Model recalled the word given in the terminal |
| Fork (`--resume <id> --fork-session`, or `forkSession()`) | New ID; CLI fork records `derived-from` |
| Terminal session picker (`/resume`) | Lists the terminal-created Session only, even after it was also resumed headless ([capture](assets/claude-code-control/terminal/terminal-picker.txt)). Program-created Sessions stay hidden, even after terminal turns were added |

- **Source**: "Claude Code leaves sessions created with `claude -p` or the Agent SDK out of the session picker and out of `claude --continue`. You can still resume one by passing its session ID" ([sessions](https://code.claude.com/docs/en/sessions)).
- **Source**: two processes resuming one Session both write to one file and "messages from one of them can be missing" later; fork to avoid it (same page).
- **Source**: resuming a Session started under another account or an API key needs `--allow-account-switch` in print mode (`claude --help`).
- **Source**: resume can cut history at a message (`resumeSessionAt`); file changes can be rolled back with checkpointing. **Probe**: `rewind_files` restored an overwritten file.

## Feature reach

| Feature | Reachable? | How | Evidence |
| - | - | - | - |
| Slash commands | Partly | Send `/name args` as a prompt; `initialize` and `supportedCommands()` list them (57 in the probe setup) | `/context`, `/usage`, `/model`, `/effort`, `/greet` worked. `/status`, `/permissions`, `/hooks`, `/memory`, `/resume`, `/rewind`, `/login` answered "isn't available in this environment" (`headless-features.jsonl`) |
| Skills | Yes | `/skill-name`, or the Model picks it; `skills` option filters; `reload_skills` | A project skill ran by name. User skills load only if the `user` setting source is on (**Source**: [features](https://code.claude.com/docs/en/agent-sdk/claude-code-features)) |
| Hooks | Yes | Settings-file hooks run as usual; SDK adds in-process callback hooks; events visible with `--include-hook-events`; `get_hooks_listing` | Project hook and SDK `PostToolUse` callback both ran |
| MCP servers | Yes | `.mcp.json` and settings, `--mcp-config`, SDK in-process tools; `mcp_status`, reconnect, toggle, `setMcpServers()` | stdio server and in-process SDK tool both called, both asked permission |
| Subagents | Yes | Built in; define more with `--agents` / `agents`; `--forward-subagent-text`; stop with `stop_task` | Foreground and background worked |
| Agent teams (subagents that run as peers) | **No** | **Source**: "Spawning teammates also requires an interactive session. In non-interactive mode … including Agent SDK sessions, Claude doesn't spawn teammates" ([agent teams](https://code.claude.com/docs/en/agent-teams)) | Not probed |
| Plan mode | Yes | `set_permission_mode plan`; approval through `can_use_tool` | Worked |
| Settings: read | Yes | `get_settings` (effective, per source, applied values), `resolveSettings()` | Worked |
| Settings: change for one Session | Yes | `--settings`, `apply_flag_settings` / `applyFlagSettings()` | Worked |
| Settings: write to files | Narrow | `updateSettings()` accepts only `outputStyle` (local) and `effortLevel` (user); `/config key=value` in `-p`; `updatedPermissions` saves rules; otherwise edit the files | **Source**: `sdk.d.ts:3670-3684`, [headless](https://code.claude.com/docs/en/headless). Writing not probed |
| Permission rules: list | Yes | `list_permission_rules` | Worked |
| Usage limits | Yes | `rate_limit_event`; `get_usage`; `/usage` as text | See below |
| Ultracode | Yes | Three routes, below | All three worked |
| Plugins | Yes (load) | `--plugin-dir`, `--plugin-url`, `plugins` option, `claude plugin …` subcommands | **Source** only |
| Checkpoint rewind | Files yes | `enableFileCheckpointing`, `rewind_files` | Worked for files |
| Context breakdown | Yes | `get_context_usage` | Worked |

### Usage limits (5-hour and weekly)

- **Source**: `rate_limit_event.rate_limit_info.rateLimitType` can be `five_hour`, `seven_day`, `seven_day_opus`, `seven_day_sonnet`, `seven_day_overage_included` or `overage`, with `status` `allowed`, `allowed_warning` or `rejected` (`sdk.d.ts:6998-7030`).
- **Source**: the full numbers behind `/usage` come from `usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET()` (control `get_usage`), described as "unstable and may change or be removed in any release without notice" (`sdk.d.ts:3757-3778`). T3 Code calls it anyway (`ClaudeProvider.ts:695`).
- **Probe**: `get_usage` returned weekly utilisation, reset time and a per-Model weekly limit. `five_hour` was `null` on this account. **Source**: some plans have no 5-hour limit ([Claude Code with Pro, Max, Ultra](https://support.claude.com/en/articles/11145838-use-claude-code-with-your-pro-max-or-ultra-plan)), so I could not observe a 5-hour window.
- **Source**: the raw `get_usage` answer also has a `behaviors` part built from local transcripts; skip it with `skip_behaviors`. **Probe**: the `/usage` text includes statistics about the user's other sessions, skills and MCP servers on the machine.

### "Ultra code"

It is **ultracode**, a Claude Code setting that makes Claude plan a *dynamic workflow* (a script that runs many subagents) for every substantive task ([workflows](https://code.claude.com/docs/en/workflows), [model config](https://code.claude.com/docs/en/model-config)). It needs workflows enabled and a Model with `xhigh` effort. A program can trigger it:

| Route | Effect | Probe |
| - | - | - |
| Launch with `--effort ultracode` | on, effort `xhigh` | `get_settings` showed `ultracode: true`, `effort: xhigh` |
| Send `/effort ultracode on` as a prompt | on, effort unchanged | "Ultracode on (this session only)…" |
| `apply_flag_settings {"ultracode": true}` | on, effort unchanged | `applied.ultracode: true`; a two-agent workflow ran |
| The word `ultracode` in a prompt | one workflow for that task | **Source** only: ignored for `-p` prompts and SDK prompts not marked `origin: {kind: "human"}` |

The word "ultra" also appears in `/code-review ultra` and `claude ultrareview`, a cloud code review that is a different feature.

### What a program loses compared with the terminal

- Commands that exist only in the terminal interface. Besides the seven probed above, the [commands page](https://code.claude.com/docs/en/commands) lists many names that the headless command list did not offer (among them `/add-dir`, `/branch`, `/btw`, `/diff`, `/export`, `/plugin`, `/sandbox`, `/status`, `/tasks`, `/workflows`, `/voice`, `/theme`, `/vim`). Some are gated by plan or platform, so absence alone is not proof. Several have a program equivalent (table above); the rest a UI would rebuild.
- Agent teams (above).
- Waiting out a usage limit: a workflow pauses until reset only in interactive or Desktop sessions; "A run doesn't pause in non-interactive mode with `claude -p` or the Agent SDK" ([workflows](https://code.claude.com/docs/en/workflows)).
- Program-created Sessions in the terminal's picker and `--continue`.
- The workspace trust dialog. **Source**: `-p` skips it and runs a folder's project hooks and `.mcp.json` servers "even in a folder you've never trusted" ([headless](https://code.claude.com/docs/en/headless)). This is not a lost feature but a lost safeguard that the driving program would have to supply.

## Sign-in and terms

### Which credential each route used (probes)

| Route | Evidence | Used the subscription? |
| - | - | - |
| Headless CLI | `apiKeySource: "none"`, `rate_limit_event` for the plan, `/usage`: "using your subscription", transcript `credential: "login"` | Yes |
| TypeScript SDK, bundled binary | `apiKeySource: "none"`, `apiProvider: "firstParty"` | Yes, without any sign-in step |
| TypeScript SDK, installed binary | same, plus `subscription_type` in `get_usage` | Yes |
| Python SDK, bundled binary | `apiKeySource: "none"` | Yes |
| Headless CLI with `--bare` | "Not logged in · Please run /login" (`headless-bare.jsonl`) | **No** |

`claude auth status` reported `authMethod: claude.ai`; no `ANTHROPIC_*` variable was set in the probe shell.

- **Source**: an `ANTHROPIC_API_KEY` in the environment takes precedence, and "In non-interactive mode (`-p`), the key is always used when present" ([authentication](https://code.claude.com/docs/en/authentication)).
- **Source**: "`--bare` is the recommended mode for scripted and SDK calls that don't need hooks, and will become the default for `-p` in a future release." Bare mode "doesn't use your claude.ai login" ([headless](https://code.claude.com/docs/en/headless)). **Inference**: a program that relies on the subscription through `claude -p` may one day need a way to turn bare mode off; the page does not say how that will work.
- **Source**: a program can see the credential and start a sign-in: `claude auth status` (JSON) and `claude auth login` ([CLI reference](https://code.claude.com/docs/en/cli-reference)). The login command was not run.

### Anthropic's statements

All quotes fetched 24 December 2026.

**[Claude Code docs, Legal and compliance](https://code.claude.com/docs/en/legal-and-compliance)**

> **OAuth authentication** is intended exclusively for purchasers of Claude Free, Pro, Max, Ultra, Team, and Enterprise subscription plans and is designed to support ordinary use of Claude Code and other native Anthropic applications.

> **Developers** building products or services that interact with Claude's capabilities, including those using the Agent SDK, should use API key authentication through Claude Console or a supported cloud provider. Anthropic does not permit third-party developers to offer Claude.ai login into their own applications, or to route requests through Free, Pro, Max, or Ultra plan credentials on behalf of their users. Moreover, developers may not collect, store, or intermediate Claude.ai credentials or session tokens — sign-in to a Claude account must complete through Anthropic's own flow.

> Nor does it prevent an end user from signing in to the unmodified Claude Code binary with their own Claude subscription, including where a platform hosts Claude Code as described under *Can customers offer Claude Code in their products?* above.

> Unless we've mutually agreed otherwise, preinstalling or running Claude Code in your products or services (e.g. in hosted sandboxes or other agent infrastructure) requires agreeing to our Commercial Terms of Service and complying with the conditions below:
> * **The Claude Code binary must not be modified.** Claude Code must be installed and run as published by Anthropic, and customers may not remove, disable, or restrict any authentication method built into it (including methods that permit signing in with a Claude account or the user's own API key).
> * **Customers may not pay for, resell, or intermediate Claude usage on their end users' behalf.** Each end user must authenticate with their own Anthropic API key, Claude subscription plan credentials, or 3P inference provider credential […]

> You can accurately say, in plain text, that your product has Claude Code preinstalled or that it runs Claude Code. But you can't use the Claude Code or Anthropic names or logos as part of your own product, feature, or company name, in your own logo, or in a way that suggests Anthropic built, endorses, or is partnered with your product.

> Advertised usage limits for Pro, Max, and Ultra plans assume ordinary, individual usage of Claude Code and the Agent SDK.

**[Agent SDK overview](https://code.claude.com/docs/en/agent-sdk/overview)** (the [quickstart](https://code.claude.com/docs/en/agent-sdk/quickstart) has the same note)

> Unless previously approved, Anthropic does not allow third party developers to offer claude.ai login or rate limits for their products, including agents built on the Claude Agent SDK. Use the API key authentication methods described in the Quickstart instead.

> Use of the Claude Agent SDK is governed by Anthropic's Commercial Terms of Service, including when you use it to power products and services that you make available to your own customers and end users […]

**[Help Center: Log in to your Claude account](https://support.claude.com/en/articles/13189465-log-in-to-your-claude-account)** (modified 16 December 2026)

> Subscription plans can only be used by subscribers, and the usage included in these plans is designed to support ordinary use of native Anthropic applications, including the Claude web, desktop, and mobile applications and Claude Code.

> The preferred way to access Anthropic services using third-party software, tools, or services ("third-party tools"), including open-source projects, is through API key authentication through Claude Console or a supported cloud provider, or through linked billing in apps that offer it. Anthropic may at its discretion allow paid subscribers who have enabled usage credits to use certain third-party tools to access Anthropic services included in paid subscription plans, but reserves the right to draw use of such third-party tools from usage credits rather than subscription limits. Users are responsible for any usage credit charges incurred this way. Use of third-party tools that misrepresent their identity to Anthropic's servers, attempt to route third-party traffic against subscription limits, or otherwise violate applicable terms or policies is prohibited and such use may be enforced against.

> If you're building a product, application, or tool for others, use API key authentication through Claude Console or a supported cloud provider. You can also offer linked billing […]

**[Help Center: Use the Claude Agent SDK with your Claude plan](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan)** (modified 30 October 2026)

> Update June 15, 2026: We've paused the previously-announced changes to Claude Agent SDK usage. For now, nothing has changed: Claude Agent SDK, claude -p, and third-party app usage still draw from your subscription limits.

> Update October 7, 2026: […] when you're signed in with your Claude plan, the Claude Agent SDK and claude -p still draw from your subscription limits.

**[Consumer Terms of Service](https://www.anthropic.com/legal/consumer-terms)** (the version served here is effective 8 October 2025 and names Irish law). Among the things you may not do (section 3):

> Except when you are accessing our Services via an Anthropic API Key or where we otherwise explicitly permit it, to access the Services through automated or non-human means, whether through a bot, script, or otherwise.

And from section 2:

> You may not share your Account login information, Anthropic API key, or Account credentials with anyone else or make your Account available to anyone else.

**[Usage Policy](https://www.anthropic.com/legal/aup)** (effective 8 December 2026) forbids to "Intentionally bypass or interfere with capabilities, restrictions, or guardrails established within our products, including by circumvention of the account sign-up or log-in process […] without prior authorization from Anthropic".

**Two programmes that do not cover this case** (both fetched): "Sign in with Claude" identifies a user and "doesn't let the app use your Claude plan" ([article](https://support.claude.com/en/articles/19079089-use-your-claude-account-to-sign-in-to-other-apps)); linked billing bills a Claude Console organisation and "Claude subscription plans […] can't be linked" ([article](https://support.claude.com/en/articles/18467148-use-your-claude-platform-account-in-a-third-party-app)). Max, Ultra and Team plans include monthly API credits that work with the Agent SDK through an API key from a linked Console organisation ([article](https://support.claude.com/en/articles/17154008-monthly-api-credits-for-max-ultra-and-team-plans)).

### The two cases

| | **A. The app starts the user's own installed Claude Code** | **B. The app embeds the SDK (with its bundled binary) and uses the user's sign-in** |
| - | - | - |
| Technically | Works (probe) | Works (probe) |
| Text that speaks toward it | A user may sign in to "the unmodified Claude Code binary with their own Claude subscription, including where a platform hosts Claude Code". Conditions for running it in a product: Commercial Terms, unmodified binary, no auth method removed, no intermediated usage | "Anthropic does not allow third party developers to offer claude.ai login or rate limits for their products, including agents built on the Claude Agent SDK" |
| Text that speaks against it | "Developers […] including those using the Agent SDK, should use API key authentication"; not permitted "to route requests through Free, Pro, Max, or Ultra plan credentials on behalf of their users"; third-party tools that "attempt to route third-party traffic against subscription limits" are prohibited | The same three, more directly |
| Where the texts are silent | Whether a GUI on the user's own computer that starts their installed `claude` counts as a "platform" hosting Claude Code or as a "third-party tool". Whether driving it through the SDK rather than by hand changes that. What "approved" or "certain third-party tools" require for one app | Whether a user running open-source software themself on their own machine differs from a developer "offering" plan limits |

- **Source**: the SDK and CLI identify themselves. The SDK can send an app name (`CLAUDE_AGENT_SDK_CLIENT_APP`) in the User-Agent header, and the Python SDK derives a package name that "the CLI sends … for a subscription login" (`_internal/_client_app.py`). Transcripts record `entrypoint` as `sdk-ts`, `sdk-cli` or `cli`.
- This report gives no legal opinion. The legal page names a contact for "questions about permitted authentication methods for your use case": [sales](https://www.anthropic.com/contact-sales).

## Could not verify

1. Whether Anthropic permits DM Bench, in case A or B, to run on a user's subscription. The texts do not name the case.
2. A live 5-hour window: `null` on this account. Also no `allowed_warning` or `rejected` rate-limit event was provoked.
3. Events for compaction, API retry, auth status, prompt suggestions and other types listed as not captured.
4. MCP elicitation, `SessionStore`, plugin loading, `updateSettings`, `claude auth login` from a program, `stop_task`, `resumeSessionAt`: read in sources only.
5. The `ultracode` keyword with `origin: human`.
6. Images and mid-turn messages through the SDKs (probed on the headless CLI only).
7. Behaviour on Linux and Windows.
8. The consumer terms as served outside the European Economic Area.
9. Which commands missing from the headless list are terminal-only and which are gated by plan or platform (seven were probed).
10. How stable the control protocol is across versions. Claude Code shipped 2.1.354 to 2.1.358 all present on this machine; I compared only 2.1.358.

## Facts the waiting decisions should weigh

**Contract between DM Bench and a Harness**

- Turns can start without a prompt (background tasks), and one prompt sent mid-turn does not get its own `result`.
- Permissions, questions and plan approval are one request-and-reply channel that blocks the agent until answered.
- The TypeScript SDK types 41 control requests and 40 message types; the Python SDK exposes fewer methods (no `list_models`, `get_usage`, `apply_flag_settings`, `get_settings`, `reload_skills` in `client.py`).
- Versions move fast, and documented features carry minimum versions. Using the user's installed binary means meeting whatever version they have; bundling means shipping about 340 MB and updating it yourself.
- Messages are typed; several shapes observed here (`tool_result_meta`, `usageScopes`, `unifiedWindows`) go beyond the documentation. A reader has to tolerate unknown fields and types.

**Who owns the session record**

- Claude Code's transcript is its own working state: format internal and changing, deleted after 30 days by default, containing email, account and organisation IDs.
- Resume needs that file (or a `SessionStore` copy). A DM Bench record of its own could be built from the event stream or `getSessionMessages`, but it would not by itself resume a Claude Code Session.
- The same Session opened in terminal and DM Bench at once can lose messages; program-created Sessions are invisible in the terminal picker.

**Technology stack**

- A TypeScript host gets the fuller SDK. Any language can drive the CLI, taking on the undocumented control protocol.
- The SDK is a subprocess per live Session, so parallel Sessions mean parallel Claude Code processes.

**Sign-in**

- The technically easy path (subscription) is the one the terms restrict for third-party developers; API keys are the path the texts point developers to, billed separately from the plan (monthly credits on some plans aside).
- DM Bench is meant to be shared and company-ready; the statements about "offering" plan limits and running Claude Code "in your products" bear on that more than on one person's own use.
- A product name or UI may not present itself as Claude Code; "Claude Code" and "Claude Code Agent" are listed as not permitted labels in the [SDK branding guidelines](https://code.claude.com/docs/en/agent-sdk/overview).

**Session view prototype**

- [`headless-session.jsonl`](assets/claude-code-control/streams/headless-session.jsonl) is a replayable 17-turn stream with every event family above and relative timestamps (`t`, seconds).

## What was removed from the captured files

Before committing I removed or replaced: email addresses; account and organisation IDs and the organisation name; the subscription plan name; API request IDs; thinking signatures (opaque encrypted blobs); the macOS user name in paths and the host name; usage percentages and reset times (replaced by the constants `11` / `0.11` and a date in 2033); the plan's spend, extra-usage and usage-scope objects; the body of the `/usage` report; and the git status and email stored in the session-context record. Placeholders look like `<email>`. [`session-file-records.jsonl`](assets/claude-code-control/session-file-records.jsonl) is one shortened record per kind, not a whole transcript. No tokens, keys or cookies were found in the files.

## Side effects on this machine

The probes added transcripts and plan files under `~/.claude/`. To test terminal resume I accepted Claude Code's "Trust this folder?" prompt for the throwaway folder `/private/tmp/dmbench-probes/claude-code-control/project`, which records that folder as trusted. No setting, sign-in state or installed version was changed. The scratch folder is `/tmp/dmbench-probes/claude-code-control/`.
