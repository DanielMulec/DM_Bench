# How each harness takes MCP servers, skills, hooks and settings from outside

Research for [ticket #16](https://github.com/DanielMulec/DM_Bench/issues/16). Probes and fetches were run on 2026-12-24 on Daniel's MacBook.

## Short answer

1. **All four harnesses accept an MCP server for one Session without editing the user's configuration**, each in its own way: Claude Code by flag or SDK option, Antigravity by a message of the Agent Client Protocol (ACP), Codex in the message that starts a thread, Pi through an extension file loaded with a flag.
2. **Skills, hooks and instructions can also be supplied per Session on all four.** Antigravity is the odd one: apart from MCP servers and a system prompt addition, its route is a folder added to the workspace that contains `.agents/`.
3. **Common ground:** an MCP server program, a `SKILL.md` skill folder and a project `AGENTS.md` can serve all four unchanged, with one condition each (below).
4. **Not common:** MCP configuration files, hooks and permission settings differ in format and meaning. Pi has no permission settings at all.
5. **The user's own setup is still loaded on top** of what DM Bench supplies. How much of it can be switched off differs.
6. **Interfaces from a tool:** asking the user a question through MCP (elicitation) works in Claude Code and Codex, not in Pi, and did not reach the client through Antigravity's ACP. HTML interfaces (MCP Apps) are drawn by none of the four programs as DM Bench would drive them. Claude Code and Codex hand a driving program what it needs to draw them itself.

## Versions looked at

| Harness | Version | Path |
|---|---|---|
| Claude Code | 2.1.358 (Agent SDK for TypeScript 0.3.358) | `~/.local/bin/claude` |
| Antigravity CLI (`agy`) | 1.6.4 | `~/.local/bin/agy` |
| Pi | 1.11.0 | `/opt/homebrew/bin/pi` |
| Codex | codex-cli 0.179.0 (source read at tag `rust-v0.179.0`) | `/opt/homebrew/bin/codex` |

GitHub Copilot was left out at Daniel's request.

## How to read this

- **[probe]** means a run on this machine showed it. The excerpt is named, and lives in [`assets/harness-extension-points/`](assets/harness-extension-points/) with the scripts in `scripts/`.
- **[doc]** means an official document or published source code states it. The links are listed at the end.
- **[inferred]** means I concluded it from the other two.
- **Model Context Protocol (MCP)**: the open protocol by which a separate program (an "MCP server") offers tools to a harness. A server is either started as a local process ("stdio") or reached over HTTP.
- **Skill**: a folder with a `SKILL.md` file that the model reads when a task matches its description. The format is published as [Agent Skills](https://agentskills.io/specification).
- **Hook**: a program or callback the harness runs at a fixed point, for example before a tool call.
- **ACP**: the [Agent Client Protocol](https://agentclientprotocol.com), the JSON protocol by which a program drives `agy acp`.
- **App server**: `codex app-server`, the JSON protocol by which a program drives Codex.

The probes used one small MCP server ([`scripts/probe-mcp.mjs`](assets/harness-extension-points/scripts/probe-mcp.mjs)) that logs what each harness sends it, plus a skill holding a password word and an instruction file holding a code word, so a reply proves what was loaded.

## Where each thing lives

`~` is the home folder. "Project" paths are relative to the Project folder.

### MCP servers

| | Claude Code | Antigravity | Pi | Codex |
|---|---|---|---|---|
| User | `~/.claude.json`, key `mcpServers` | `~/.gemini/config/mcp_config.json` | `~/.pi/agent/mcp.json` | `~/.codex/config.toml`, tables `[mcp_servers.<name>]` |
| Project | `.mcp.json` (approval asked); a private per-project list in `~/.claude.json` | `.agents/mcp_config.json` | `.pi/mcp.json` (needs project trust) | `.codex/config.toml` (trusted projects only) |
| Also from | plugins, claude.ai connectors | plugins | extensions | plugins |
| Format | JSON `mcpServers`: `command`, `args`, `env`, or `type` + `url` | JSON `mcpServers`: `command`, `args`, `env`, or `serverUrl` (`url` works), `disabled`, `timeoutSeconds` | JSON `mcpServers`: `command`, `args`, `env`, `cwd`, or `url`, `headers`; `exposure` | TOML: `command`, `args`, `env`, or `url`; `enabled`, `tool_timeout_sec`, approval settings |

Shape as found on this machine, with placeholders for every value:

```json
{ "mcpServers": { "<name>": { "command": "<program>", "args": ["<arg>"], "env": { "<VARIABLE>": "<secret>" } } } }
```

```toml
[mcp_servers.<name>]
command = "<program>"
args = ["<arg>"]
env = { "<VARIABLE>" = "<secret>" }
```

### Skills

| | Claude Code | Antigravity | Pi | Codex |
|---|---|---|---|---|
| User | `~/.claude/skills/` | `~/.gemini/config/skills/`, `~/.agents/skills/` | `~/.pi/agent/skills/`, `~/.agents/skills/` | `~/.agents/skills/` |
| Project | `.claude/skills/` | `.agents/skills/` | `.pi/skills/`, `.agents/skills/` | `.agents/skills/` |

- `.agents/skills/` is read by three of the four **[doc]**. Claude Code's documentation says it does not read `.agents/` **[doc]**. On this machine `~/.claude/skills/` holds symbolic links into `~/.agents/skills/`, which is how Claude Code sees the same skills.
- Codex listed the `~/.agents/skills/` skills even when its own folder was moved elsewhere with `CODEX_HOME` **[probe: `codex-appserver.txt`]**. Its documentation does not list `~/.codex/skills/` as a location.
- Pi's user settings can add further folders; on this machine they add `~/.codex/skills`.

### Hooks

| | Claude Code | Antigravity | Pi | Codex |
|---|---|---|---|---|
| Where | `hooks` in any `settings.json`, plugin `hooks/hooks.json` | `~/.gemini/config/hooks.json`, `.agents/hooks.json`, plugins | TypeScript extensions in `~/.pi/agent/extensions/`, `.pi/extensions/` | `hooks.json` or `[hooks]` in `config.toml`, user and project; plugins |
| Shape | event → matcher → handlers | named group → event → handlers | code: `pi.on("tool_call", …)` | event → matcher → handlers |
| Handler kinds | command, HTTP, MCP tool, prompt, agent | command only | any code | command and MCP tool (prompt and agent are skipped) |
| Events | about 35 | 6 | extension events, including tool calls | about 14 |
| Trust | project settings need folder trust | the CLI asks for folder trust at startup | project extensions need project trust | each non-managed hook must be trusted by its hash before it runs |
| If the hook itself fails | exit code 2 blocks | fails open: the tool runs | exception handling is the extension's | a failing `PreToolUse` can let the tool run |

All rows **[doc]**. Claude Code, Codex and Antigravity pass the event as JSON to a command and read a decision back, but the event names, input fields and decision fields differ.

### Permission settings

| | Claude Code | Antigravity | Pi | Codex |
|---|---|---|---|---|
| Where | `permissions` in `~/.claude/settings.json`, `.claude/settings.json`, `.claude/settings.local.json`, managed settings | `permissions` in `~/.gemini/antigravity-cli/settings.json` | none | `approval_policy`, `sandbox_mode` or permission profiles in `config.toml`; `rules/*.rules` |
| Rules look like | `allow` / `ask` / `deny` lists of `Tool(pattern)`, MCP tools as `mcp__server__tool` | `allow` / `ask` / `deny` lists of `action(target)`, MCP tools as `mcp(server/tool)` | an extension decides in code | a sandbox level plus an approval policy; command rules in Starlark, a Python-like language |
| Presets | permission modes (`default`, `acceptEdits`, `plan`, `auto`, `dontAsk`, `bypassPermissions`) | `toolPermission` presets and modes (`default`, `accept-edits`, `auto`, `plan`) | none | the pairs of sandbox level and approval policy |

All **[doc]**, except that the user-level files were also read on this machine. Pi "does not ask for approval before every tool call" (`docs/security.md:3`). The Pi on this machine has a third-party permission extension installed; that is an add-on, not Pi.

### Instruction files

| | Claude Code | Antigravity | Pi | Codex |
|---|---|---|---|---|
| User | `~/.claude/CLAUDE.md`, `~/.claude/rules/` | `~/.gemini/AGENTS.md` or `GEMINI.md`, `~/.gemini/config/rules/` | `~/.pi/agent/AGENTS.md` or `CLAUDE.md` | `~/.codex/AGENTS.md` (or `AGENTS.override.md`) |
| Project | `CLAUDE.md`, `.claude/CLAUDE.md`, `.claude/rules/`; `AGENTS.md` **only if no `CLAUDE.md`** is in the folder or above | `AGENTS.md`, `GEMINI.md`, `.agents/rules/` | `AGENTS.md`, `CLAUDE.md` | `AGENTS.md`, `AGENTS.override.md` |

All **[doc]**. Claude Code reads `AGENTS.md` directly from version 2.1.277, and its documentation says some Sessions cannot.

## Per-session supply

The question for each: can the program that starts the harness hand it something for one Session, leaving the user's files alone?

| Supplied thing | Claude Code | Antigravity (`agy acp`) | Pi (`--mode rpc`) | Codex (app server) |
|---|---|---|---|---|
| MCP server | yes **[probe]**: `--mcp-config`; SDK `mcpServers`, `setMcpServers()` | yes **[probe]**: `mcpServers` in `session/new` | yes **[probe]**: extension calls `pi.registerMcpServer()` | yes **[probe]**: `config.mcp_servers` in `thread/start` |
| Tool run by the driving program, no separate server | yes **[probe]**: SDK `createSdkMcpServer()` | no route found | only inside Pi's process, by `pi.registerTool()` **[probe]** | yes **[probe]**: `dynamicTools` (marked experimental) |
| Skills | yes **[probe]**: `--plugin-dir` / SDK `plugins` | yes **[probe]**: added folder with `.agents/skills/` | yes **[probe]**: `--skill <path>` | yes **[probe]**: `skills/extraRoots/set` (for the whole server process) |
| Hooks | yes **[probe]**: `--settings`; SDK callbacks | yes **[probe]**: added folder with `.agents/hooks.json` | yes **[probe]**: extension events | yes **[probe]**: `config.hooks` plus their trust hashes |
| Instructions | yes **[probe]**: `--append-system-prompt-file`; SDK `systemPrompt` | yes **[probe]**: `_meta.antigravity.systemPrompt.append`, or `AGENTS.md` in the added folder | yes **[probe]**: `--append-system-prompt` | yes **[probe]**: `developerInstructions` |
| Permissions | **[doc]** `--permission-mode`, `--allowedTools`, `--settings`; SDK `canUseTool` **[probe]** | the Session's mode, and answering `session/request_permission` **[probe]**; no `--settings` flag on `agy acp` | `--tools`, `--exclude-tools` **[doc]**; an extension asks the driver **[probe]** | `approvalPolicy` and `sandbox` on the thread **[probe]**, overridable per turn **[doc]** |

### Claude Code

- One command supplied an MCP server, a skill, two hooks, instructions and allowed tools: see [`scripts/claude-probe.sh`](assets/harness-extension-points/scripts/claude-probe.sh). The reply contained the tool result, the skill's word and the instruction code word, and both hooks ran **[probe: `claude-cli.txt`]**. `~/.claude/settings.json` and the user's MCP list were unchanged.
- The Agent SDK did the same with functions instead of files: an in-process tool, a stdio server, a `PreToolUse` callback, a permission callback and an elicitation callback **[probe: `claude-sdk.txt`]**.
- **What still loads:** with the CLI flags above, the user's settings, hooks, skills and plugins loaded too (the Session even took the user's permission mode, `auto`) **[probe]**. `--strict-mcp-config` drops other MCP servers. `--setting-sources` or SDK `settingSources: []` drops user, project and local settings; managed settings and `~/.claude.json` are still read **[doc]**. `--bare` turns off all discovery **[doc]**.

### Antigravity

- `session/new` takes `mcpServers` (stdio and HTTP). The server started, the tool ran, and the permission question arrived at the driver **[probe: `agy-acp.txt`]**.
- `session/new` also takes `additionalDirectories`. An added folder supplied all of: `.agents/mcp_config.json`, `.agents/skills/`, `.agents/hooks.json` and `AGENTS.md`. `_meta.antigravity.systemPrompt.append` added instructions **[probe: `agy-acp-dir.txt`]**.
  - In the first run the Model answered that it had no `dmbench_ping` tool although the server from the folder had started and listed it. Told to call it through `call_mcp_tool`, it did. Antigravity loads MCP tools lazily: the Model finds them when it looks.
  - The added folder is part of the workspace, so the agent can read it, and presumably write it **[inferred]**.
- Print mode (`agy -p`) has `--add-dir`, which loaded the same folder, and `--settings` for one Session; a `deny` rule passed that way blocked the MCP call **[probe: `agy-print.txt`]**. `agy acp` has `--add-dir` but no `--settings`.
- **What still loads:** the user's own skills and MCP servers were present, also with `--include-default-customizations=false` **[probe]**. I found no switch that removes them. `--gemini-dir` moves the whole configuration folder; its effect on the sign-in was not tested.
- **Side effect:** Antigravity wrote the tool descriptions of each supplied server to `~/.gemini/antigravity-cli/mcp/<server name>/` and left them there **[probe]**. The settings and configuration files were unchanged.

### Pi

- There is no command-line flag or RPC command that takes an MCP server. The route is an extension (a TypeScript file) loaded with `-e`, which calls `pi.registerMcpServer()` for the current Session. One flag set supplied the server, a tool, a permission gate, a skill and instructions **[probe: `pi-rpc.txt`, [`scripts/pi-ext.ts`](assets/harness-extension-points/scripts/pi-ext.ts)]**.
- The extension's permission question arrived at the driver as `extension_ui_request` with `method: "confirm"`, and the driver's answer let the tool run.
- By default Pi does not show MCP tools to the Model directly; it reaches them through a scripting tool (`codemode`). `exposure: "direct"` makes them ordinary tools **[doc]**; the probe set it.
- A server in the user's `mcp.json` with the same name wins over a registered one **[doc]**.
- **What still loads:** `--no-extensions`, `--no-skills`, `--no-context-files` and `--no-mcp` switch off each kind; explicit paths still load **[doc]**. The user's skills loaded in the probe despite `--no-extensions` (52 user-level skills and prompt commands) **[probe]**. `--no-mcp` also disables supplied servers. To switch off single user servers, the probe put `enabled: false` entries in a `.pi/mcp.json` in its scratch Project and passed `--approve` **[doc]**; no trace of those servers appeared in the system prompt.

### Codex

- `thread/start` took an MCP server, hooks, developer instructions and a tool whose calls come back to the driver (`dynamicTools`); `skills/extraRoots/set` added a skill folder. One turn on `gpt-6-luna` used all of them **[probe: `codex-turn.txt`]**. `~/.codex/config.toml` was unchanged.
- Supplied MCP servers are **added to** the user's, they do not replace them **[probe]**. The probe switched each user server off by passing `enabled: false` for it in the same request. The user's own hooks from `~/.codex/hooks.json` still ran.
- Hooks passed for one Session start as untrusted. The driver can trust them in the same request by passing the hash that `hooks/list` reports **[probe: `codex-trust.txt`]**.
- Under approval policy `on-request` Codex asked the driver before running the supplied MCP tool, offering to remember the answer for the `session` or `always` **[probe]**. What `always` writes was not tested.
- `dynamicTools` are kept with the thread and restored on resume **[doc]**.
- **Side effect:** `thread/start` writes `trust_level = "trusted"` into the user's `config.toml` when the folder has no trust decision yet, looks like a project (Git, `.codex/`, or a root marker) and the Session may write to it **[probe: `codex-trust.txt`, in an isolated `CODEX_HOME`]** **[doc: `app-server/src/request_processors/thread_processor.rs:1660-1682`, `app-server/README.md:396`]**. A read-only sandbox did not write it.
- `codex exec` has `--ignore-user-config`; the app server does not. The `-c key=value` flag is marked deprecated in this version's help.

## Common ground

### One definition for all four?

| Thing | Same file or program for all four? | What has to differ |
|---|---|---|
| MCP server (the program) | **Yes.** The same probe server ran under all four **[probe]** | the wrapping: JSON file, ACP message (where `env` is a list of name and value pairs), extension call, TOML or JSON override |
| Skill (`SKILL.md` folder) | **Yes, the file.** One skill file was read by all four **[probe]** | where it is found or how it is pointed at. Extra front-matter fields are harness-specific. Claude Code and Codex listed it as `<plugin>:<skill>`, Pi and Antigravity by its plain name |
| Hooks | **No** | formats, event names, decision fields, trust. Pi has only code extensions |
| Permission settings | **No** | different concepts; Pi has none |
| Project instructions (`AGENTS.md`) | **Yes, if the Project has no `CLAUDE.md`** **[doc]** | user-level files sit in four different places |

### MCP details that differ under the same protocol

| | Claude Code | Antigravity | Pi | Codex |
|---|---|---|---|---|
| Protocol version used with the probe server **[probe]** | tried 2026-07-28, then 2025-11-25 | the same | 2025-11-25 | tried 2026-07-28, then 2025-06-18 |
| How a call appears to the driver **[probe]** | a tool named `mcp__server__tool`, loaded on demand | a wrapper, `call_mcp_tool(ServerName, ToolName)`, loaded on demand | a tool named `mcp__server__tool` (with `direct` exposure) | an `mcpToolCall` item with `server` and `tool` fields |
| Session identity sent with a tool call **[probe]** | tool-use id only | conversation id and root conversation id | none | thread id |
| Default time limit for one tool call **[doc]** | about 28 hours overall; 30 minutes without progress (stdio), 5 (HTTP) | 180 seconds (`timeoutSeconds`) | 60 seconds, reset by progress | 60 seconds (`tool_timeout_sec`) |

### Plugin packaging

[Agent Plugins](https://agent-plugins.org) (specification 1.1.0) is a shared package format: `plugin.json`, `skills/`, `mcp.json`, `hooks.json`. Its list of compatible clients includes Antigravity and ChatGPT & Codex, not Claude Code and not Pi **[doc]**. Codex's documentation limits bundled hooks to plugins installed by hand in the desktop app. Claude Code has its own layout (`.claude-plugin/plugin.json`, `.mcp.json`, `hooks/hooks.json`) with the same `skills/` folder. I did not load an Agent Plugins package in any harness.

## Interface from a tool

Two things in MCP let a tool reach the user:

- **Elicitation**, part of the core specification: a server asks for a few typed fields (a "form") or asks the user to open a web address.
- **MCP Apps**, an official extension (`io.modelcontextprotocol/ui`): a tool names an HTML page (`ui://…`) that the host shows in a sandboxed frame and that can talk back.

A client only gets these if it declares them to the server.

| | Claude Code | Antigravity | Pi | Codex |
|---|---|---|---|---|
| Declares elicitation to servers **[probe]** | form and URL | form and URL | no | form and URL |
| A form question reaches the driving program **[probe]** | yes (SDK `onElicitation`). `claude -p` without a handler answers `cancel` | **no** over ACP: answered `cancel`, although the client had declared form support | no: "method not found" | yes (`mcpServer/elicitation/request`). Declined under approval policy `never` |
| Declares MCP Apps to servers **[probe]** | no | no | no | **only if the driver declares it**, then passed on |
| Draws an MCP App itself | no in Claude Code **[doc]** | the Antigravity **App** does; the **CLI** does not **[doc]** | no, `ui://` resources are omitted **[doc]** | the app server draws nothing; that is the driver's job **[inferred]** |
| Gives the driver what it needs to draw one | yes **[probe]**: tool `_meta.ui` from `mcpServerStatus()` and `readMcpResource()` | nothing seen over ACP; not tested with a UI tool | no | yes **[probe]**: `mcpServerStatus/list`, `mcpServer/resource/read`; also `mcpServer/tool/call` |

Further detail:

- **Codex elicitation policy** **[doc: `codex-mcp/src/elicitation.rs:627-700, 766`]**: under approval policy `never` a form is declined. The exception: with full access, and a driver that declares the `openai/standard-form-input` extension, a form with fields is passed to the driver **[probe: `codex-trust.txt`]**. A question with no fields is accepted automatically when approvals are automatic.
- **Claude Code and MCP Apps:** it hands the driver the data but does not tell the server that the host can draw interfaces. A server that follows the extension and offers its interface only to clients that declare it would offer plain text **[inferred]**. The SDK's type definitions also contain a control message for calling a tool without a Model turn (`mcp_call`), which a view's buttons would need; I found no public method for it.
- **Codex** fills the field `mcpAppUi` on a tool call only for tools that also set OpenAI's own display-mode metadata **[doc]**. The standard `ui.resourceUri` is available from `mcpServerStatus/list`.
- **Each harness also has its own questions to the user**, outside MCP: Claude Code's `AskUserQuestion`, Antigravity's questions as ACP elicitation forms **[doc]**, Pi's `select` / `confirm` / `input` / `editor` requests from extensions (its custom terminal components do not work over RPC), Codex's `item/tool/requestUserInput`.
- **All four report a tool's name and arguments to the driving program** as the call happens **[probe]** (Antigravity wraps them in `call_mcp_tool`). A driver can therefore draw something of its own from a call to its own tool, without any MCP extension **[inferred]**.

## Could not verify

- Whether Antigravity's 180-second tool limit also applies to servers supplied through ACP (the ACP message has no field for it), and how any of the four behaves on a long tool call in practice. No timeout was probed.
- Elicitation in Antigravity's print mode, `--input-format stream-json` or terminal interface; only ACP was tested.
- Whether Antigravity over ACP passes a tool's `structuredContent` or `_meta` to the client; no UI tool was called there.
- Antigravity: whether folder trust affects added folders; whether a `PreToolUse` hook from an added folder can deny (only `PreInvocation` was run); whether a supplied server with the same name as a user server replaces it.
- Claude Code: which definition wins when `--mcp-config` names a server the user already has.
- Codex: whether a resumed thread needs its MCP servers and hooks passed again; the experimental `selectedCapabilityRoots` field of `thread/start`, which by its types and source loads a plugin folder for one thread, was not tried. Probes that would make `thread/start` record trust in the real `~/.codex/config.toml` were not run.
- Moving a harness's whole configuration folder (`CLAUDE_CONFIG_DIR`, `--gemini-dir`, `PI_CODING_AGENT_DIR`, `CODEX_HOME`) to isolate a Session: the effect on each sign-in was not tested.
- What a server speaking only MCP 2026-07-28 would see. The probe server rejected the newer discovery request, so all four fell back.
- MCP servers over HTTP were not probed; all probes used stdio.
- `agy acp` has an `--ide-mcp-port` flag for a host's own tool server; it was not tried.
- The Antigravity Python SDK accepts tools, MCP servers, hooks and skill paths in code, but needs an API key or Google Cloud credentials rather than the subscription sign-in (see `research/other-harnesses-control`). It was not run.

## Facts the waiting decisions should weigh

For ticket #5 (the contract between DM Bench and a harness) and ticket #13 (room for the rest of the vision). These are facts and trade-offs, not decisions.

1. **Two ways to "add once" exist.** DM Bench can write its single definition into each harness's own files (it then also works outside DM Bench, but DM Bench edits the user's files and must track what it wrote), or supply it at Session start (the files stay untouched, but it exists only in DM Bench's Sessions). Per-session supply works on all four for MCP, skills, hooks and instructions. The vision also asks to edit the harnesses' own settings, which is the first way.
2. **Per-session supply is not one mechanism.** It is flags or SDK options (Claude Code), protocol messages (Codex, Antigravity), an extension file (Pi) and a folder on disk (Antigravity's skills and hooks). An adapter must be able to produce files for a Session, not only messages.
3. **A supplied MCP server can carry the Session's identity** in its arguments, environment or address, since each Session gets its own definition. This matters because what the harnesses send with a tool call differs, and Pi sends nothing.
4. **An MCP server from DM Bench is the one tool route all four share.** It is a candidate carrier for subagents, Sessions talking to each other and DM Bench's own interfaces. The limits to weigh: default time limits from 60 seconds to many hours, different tool naming (which permission rules and hooks match on), and Pi's and Antigravity's lazy loading, which can keep a Model from seeing a tool at once.
5. **Asking the user through MCP does not work everywhere.** A tool of DM Bench's own that waits while DM Bench shows the question in its own interface avoids elicitation, at the price of staying inside the time limits.
6. **Drawing interfaces is DM Bench's job on all four.** MCP Apps gives a standard format, but the harnesses support it unevenly (Codex yes if declared, Claude Code data only, Antigravity CLI and Pi no). Drawing from a tool call's arguments works on all four but is DM Bench's own format.
7. **One permission setting is a translation, not a copy.** Claude Code and Antigravity have similar rule lists, Codex has a sandbox plus an approval policy, Pi has nothing without an extension. Hooks used as safety gates fail open in Antigravity and can in Codex.
8. **The user's own setup rides along.** The user's hooks, skills and servers change what a DM Bench Session can do, and can collide by name. Claude Code and Pi offer switches to leave them out, Codex only piece by piece, Antigravity none that I found.
9. **Running a harness can write to the user's home** even when nothing is supplied permanently: Codex's project trust, Antigravity's cached tool descriptions.
10. **Some routes are young.** Codex's `dynamicTools` is marked experimental, the Antigravity `_meta` fields are its own additions to ACP, and MCP-over-ACP (tools carried over the ACP connection itself) is still a proposal.

## Sources

Fetched 2026-12-24:

- Claude Code, under `https://code.claude.com/docs/en/`: `mcp`, `settings`, `hooks`, `skills`, `permissions`, `permission-modes`, `plugins-reference`, `memory`, `cli-reference`, `agent-sdk/mcp`, `agent-sdk/typescript`, `agent-sdk/claude-code-features`
- Codex, under `https://developers.openai.com/codex/`: `mcp`, `config-basic`, `config-advanced`, `skills`, `hooks`, `guides/agents-md`, `agent-approvals-security`, `rules`, `plugins/build`, `app-server`
- Antigravity, under `https://antigravity.google/docs/`: `mcp`, `skills`, `rules`, `hooks`, `plugins`, `permissions`, `cli/reference`, `customization-discovery`, `workspace-trust`, `acp`, `mcp-apps`
- MCP: `https://modelcontextprotocol.io/specification/2025-11-25/client/elicitation`, `…/specification/2026-07-28/client/elicitation`, `…/extensions/apps/overview`; the client matrix at `github.com/modelcontextprotocol/modelcontextprotocol`, `docs/extensions/client-matrix.mdx`
- `https://agentskills.io/specification`, `https://agent-plugins.org` (and `/llms.txt`, `/compatible-clients`)

On this machine:

- Pi's documentation in `/opt/homebrew/lib/node_modules/@earendil-works/pi-coding-agent/docs/`: `mcp.md`, `extensions.md`, `skills.md`, `security.md`, `configuration.md`, `settings.md`, `cli.md`, `rpc-extension-ui.md`, `sdk.md`
- Codex source at `rust-v0.179.0` (`def35dcf`): `codex-rs/codex-mcp/src/elicitation.rs`, `client_capabilities.rs`, `codex-rs/app-server/`
- Agent Client Protocol repository (`aa4aba32`): `docs/protocol/v1/session-setup.mdx`, `elicitation.mdx`, `docs/rfds/mcp-over-acp.mdx`
- Agent SDK type definitions, `@anthropic-ai/claude-agent-sdk` 0.3.358, `sdk.d.ts`

## What was removed before publishing

- The home folder path is written as `~`. No email address, account id, organisation id, token, key or cookie appears.
- Session, conversation, thread and tool-call ids were replaced with `<id>` in the excerpts.
- The evidence files are excerpts: the raw logs, which contain the user's lists of skills, hooks, plugins and servers, were not copied. In the Antigravity excerpt the user's skill and server names are replaced.
- Every value in the user's configuration files is left out; only the shape is shown.
