<!-- Scout report for the ticket "Does the architecture leave room for the rest of the vision" (https://github.com/DanielMulec/DM_Bench/issues/13). Read in the clone, nothing run, written on 25 December 2026. Unreviewed: the ticket's resolution says which lines were opened again. -->

# How Orca handles fifteen feature areas

Read at commit bcf5e20a. Nothing was run. Paths are relative to `references/orca`. In this report the "runtime" is Orca's host program, and "RPC" is its request-and-reply protocol.

## 1. Outside bots controlling the app

- **Has it:** Yes, through the `orca` command line and the protocol behind it. I found no MCP endpoint and no public HTTP API for Orca's functions (searched `McpServer`, `tools/call`, `serverInfo` in `src/` and `cloud/apps/`).
- **Where:** In the runtime. "Windows, the CLI, phones and other computers are clients of it" (`docs/ARCHITECTURE.md:5`).
- **How:** The command line calls the same methods the clients call, over a Unix socket or named pipe (`docs/ARCHITECTURE.md:38`). On the same computer it proves itself with a random token that the runtime writes into a metadata file (`src/main/runtime/rpc/server/runtime-rpc-state.ts:87`, `runtime-rpc-request-admission.ts:240-245,282-288`); that token grants owner rights. To reach another host it uses a pairing code (`src/cli/runtime/client.ts:71-72`) and gets paired-computer rights: everything except desktop control (unless granted) and pairing administration (`src/main/runtime/rpc/callers/rpc-caller-scope.ts:43`).
- **A bot with no shell** can only reach Orca's own "bots": through chat connectors, or a webhook URL that "can start the automation", optionally with a signing secret (`docs/site/content/docs/bots/connectors.mdx:161-163`). Webhooks go through Orca Cloud. I did not check whether a webhook caller gets any result back.

## 2. Tools the app gives to the harnesses it runs

- **Has it:** Yes. Orca's own functions come as the `orca` command line, plus skills (instruction folders) and short system-prompt text. They are not MCP tools.
- **Where:** The runtime prepares each agent process.
- **How:** The command groups cover worktrees, files and terminals; agent launch and multi-agent orchestration (messages, tasks, workers, gates); the built-in browser; computer use and emulators; automations and bots; Linear, Jira, Google and chat apps; artifacts and plugins (`src/cli/specs/index.ts:57`, `skills/`). System-prompt text is used for inline visuals (`src/main/native-chat/conversation-files/native-chat-visuals-delivery.ts:105`), bot chats (`src/main/claude/structured/launch/claude-bot-session-options.ts:44`) and an Antigravity host note (`src/main/antigravity/antigravity-orca-host-prompt.ts:6-17`).
- **MCP servers** that agents do get are the user's and plugins' own, chosen per session by agent and workspace (`src/main/mcp-servers/session-mcp-launch.ts:1-3`).
- **Tying a call to a session:** Orca puts `ORCA_AGENT_SESSION_ID` into the agent's environment and pins the path of its own CLI (`src/main/runtime/agent-session/environment/structured-session-child-env.ts:99-133`). This is a claim of identity, not a permission limit: it is "Valid only on the same host/user" (`src/shared/agent-session/lifecycle/launch/agent-session-caller-env.ts:1`). Terminal agents are identified by `ORCA_TERMINAL_HANDLE` (`:104-117`). Where several chats share one tool process, each session gets a token that the CLI trades for the identity (`src/main/runtime/rpc/methods/structured-sessions/identity/structured-agent-session-tool-caller.ts:8-20`). Separate tokens key the relay that adds credentials to MCP calls (`agent-session-caller-env.ts:57-60`).

## 3. Sessions talking to each other, and harness as subagent

- **Has it:** Yes, called orchestration. It works across harnesses: `worker-start --agent codex` from a Claude chat (`src/cli/skills/guides/orchestration.md:1-19`). The guide keeps plain research in the harness's own subagents unless the user asks for Orca workers or a named agent (`:12-14`).
- **Where:** In the runtime, with a mailbox database. A worker is a full session, possibly in its own worktree or on a paired server (`docs/site/content/docs/cli/orchestration.mdx`, "Federated workers").
- **Long work:** The call does not block until the child finishes. `worker-start` waits only for the worker to become ready (default 60 s, `src/shared/orchestration/orchestration-timing-budgets.ts:6`; a comment says 90–110 s with prompt checks, `src/main/runtime/rpc/server/runtime-rpc-long-poll.ts:35`). Then: "After starting workers, end your turn. Orca wakes the coordinator when a worker reports, asks, or stops." (`orchestration.mdx:64`).
- **How the answer arrives:** A chat gets the whole message as a new, queued turn (`src/main/runtime/orchestration/mailbox/structured-pointer/structured-mailbox-pointer-host.ts:284`). A terminal agent gets a short typed notice, "Run `orca orchestration check`" (`src/main/runtime/orchestration/mailbox/formatting/message-formatting.ts:221-236`). Orca never types the message itself into a terminal (`orchestration.mdx:223`).
- **Questions from the child:** `ask` "returns at once with `pending: true`" (`orchestration.mdx:177`).
- **Tool time limits:** Blocking is opt-in (`--wait`), 10 minutes by default and 30 at most for `ask`; a timeout leaves the question pending (`src/cli/specs/orchestration.ts:247`). The CLI prints a keepalive line every 15 s while `check` waits (`src/cli/orchestration/messages/check-keepalive.ts:1-31`). For Claude, Orca tracks `check --wait` and `worker-start` commands that move to the background, so the session reads as waiting on agents (`src/main/claude/child-work/claude-agent-wait-calls.ts:14-37`). I found no code that raises a harness's tool time limit (searched `BASH_DEFAULT_TIMEOUT`, `BASH_MAX_TIMEOUT`, `MCP_TOOL_TIMEOUT`).
- Nesting depth defaults to 4 (`orchestration.mdx:24`).

## 4. Interfaces an agent produces inside the conversation

Orca has two agent-made kinds and some of its own.

**Inline visuals**
- The agent writes an HTML file into a per-chat scratch folder and puts a line `::orca-visual{file="chart.html" title="Usage"}` in its reply (`src/shared/native-chat/visuals/native-chat-visual-directive.ts:1-7`). The limit is 512 KiB (`:24`). A bundled skill teaches this (`resources/native-chat-visuals/skills/orca-chat-visuals`).
- Desktop draws it in an iframe with `sandbox="allow-scripts"` and no same-origin access (`src/renderer/src/components/native-chat/media/visuals/NativeChatVisualFrame.tsx:209-210`).
- **A click cannot come back to the agent.** The frame only reports size, scrolling and link clicks, and answers pings (same file, `:122-170`; `src/shared/native-chat/visuals/native-chat-visual-shell.ts:254-275`).
- The phone draws it too, in an iframe inside its web page, at a fixed 320 px height. If the installed app shell cannot run scripts safely, it shows a static version (`mobile/src/session/native-chat/visual/MobileNativeChatVisualFrame.tsx:24-45,107-135`).

**MCP Apps** (interactive HTML supplied by an MCP server)
- Claude and Codex chats only: "a tool can show an interactive MCP App beneath its tool call" (`docs/site/content/docs/agents/native-chat.mdx:110`).
- The page is saved with the chat (`src/main/native-chat/mcp-apps/mcp-app-snapshot.ts:1`) and drawn with `sandbox="allow-scripts allow-forms"` and a content security policy (`src/renderer/src/components/native-chat/mcp-apps/NativeChatMcpAppFrame.tsx:412-413`, `src/shared/native-chat/mcp-apps/native-chat-mcp-app-document.ts:8-22`).
- Clicks come back: the app can send a user message, update the model's context, or call tools on its server (`src/renderer/src/components/native-chat/mcp-apps/mcp-app-host-extras.ts:95-135`, `src/renderer/src/components/native-chat/mcp-apps/mcp-app-host.ts:156-164`). The person confirms some tool calls first (`src/main/native-chat/mcp-apps/mcp-app-confirmation.ts:1`).
- The paired web client draws them, without downloads (`src/renderer/src/components/native-chat/mcp-apps/mcp-app-frame-extras.ts:129-130`). **The phone does not:** I searched `mcpApp|McpApp|mcp-app` in `mobile/src` and `mobile/app` and found only MCP server settings screens, and the phone's method list has `readVisual` but no MCP App method (`src/main/runtime/rpc/server/runtime-rpc-mobile-agent-session-methods.ts:51`).

**Orca's own cards** (approvals, questions, bot cards) are data drawn by Orca's components (`src/shared/native-chat/bot-cards/native-chat-bot-card-kind.ts:1-3`). Separately, `orca artifacts share` publishes an HTML or Markdown file to Orca Cloud (`src/cli/specs/artifacts.ts:13-21`), and the phone shows it in a WebView (`mobile/src/artifacts/ArtifactViewer.tsx:28-40`).

## 5. Views other than the conversation

- **Has it:** Yes. The desktop has Tasks, Activity, Automations, Artifacts and other top-level views (`src/shared/ui-chrome/ui-chrome-types.ts:133-142`).
- **Attention:** An experimental Activity inbox collects finished turns, waiting agents and "Needs you" items, with read state synced to paired devices (`docs/site/content/docs/activity.mdx:14-20`). The phone home has a "Needs you" section (`mobile/src/home/MobileHomeFeedAgents.tsx:127-140`). There is also a Workspace Board (`docs/site/content/docs/settings.mdx:221`); the agent kanban is "no longer offered to new users" (`docs/site/content/docs/model/agents-sessions.mdx:30`).
- **Trackers:** GitHub, GitLab, Linear, Jira (`src/shared/work-items/task-providers.ts:1-3`). GitHub Projects boards can be dragged (`docs/site/content/docs/review/github.mdx:72`).
- **Where and credentials:** The host does the calls (`src/main/github/`, `src/main/linear/`). Linear takes a personal token (`docs/site/content/docs/review/linear.mdx:13`), stored encrypted on the host (`src/main/linear/accounts/linear-token-store.ts:40`). GitHub relies on the `gh` sign-in (`github.mdx:76`). A phone can submit a Linear or Jira token to the host (`src/main/runtime/rpc/server/runtime-rpc-mobile-tracker-methods.ts:6-15`).
- **Agent control:** Yes, by CLI: `orca linear` (`linear.mdx:36`) and `orca worktree set --workspace-status` to change a workspace's board status (`src/cli/specs/worktree-set.ts:8`).
- **Inside a conversation:** I found no way to show a board or tracker view in a chat (searched `src/shared/native-chat` for issue, PR and task directives). Only cards appear there.

## 6. Editors, diffs and Git history

- **Libraries, desktop:** Monaco for code and diffs (`package.json:358`), Tiptap for rich Markdown (`package.json:296`), `@pierre/diffs` for diff cards in chat (`package.json:278`), and Orca's own Git graph (`src/renderer/src/components/editor/git-graph/`).
- **Path:** For a local project the window uses IPC channels only it has: `window.api.fs.writeFile` and `window.api.git.history`. For a paired server it calls the shared RPC methods `files.write` and `git.history` (`src/renderer/src/runtime/files/mutations/runtime-file-mutation-client.ts:66,101`, `src/renderer/src/runtime/source-control/git/runtime-git-status-client.ts:264,273`). The window therefore has two paths. Agent chat uses a third shape: IPC `runtime:call` into the same dispatcher as everyone else (`src/main/ipc/runtime.ts:152-198`).
- **Unsaved text:** In the window's store, saved into the workspace session as `dirtyDraftContent` (`src/renderer/src/lib/workspace/persistence/workspace-session.ts:152`). Docs say files "save on blur and after short idle periods" (`docs/site/content/docs/editing/monaco.mdx:10`), but the code default is `editorAutoSave: false` (`src/shared/settings/default-global-settings.ts:67`). The phone keeps its own drafts (`mobile/src/drafts/`, `docs/site/content/docs/mobile.mdx:96`).
- **Phone:** The session and files screens are a **web page that the desktop delivers** (React Native code built for the web), shown in a native web view shell: "The desktop serves the bundle" (`mobile/app/h/[hostId]/session/[worktreeId].tsx:31,110`, `mobile/app/h/[hostId]/files/[worktreeId].tsx:45`). It reaches the host over a bridge through the native app; "The page has no websocket transport" (`mobile/web-entry/web-overrides.json:14`).
- **What is inside that page:** No Monaco or CodeMirror. Code files are edited in a plain `TextInput` (`mobile/src/files/preview/MobileFilePreviewEditableSource.tsx:49`). Markdown has Orca's own `contenteditable` editor using `markdown-it` and `execCommand` (`mobile/src/components/rich-markdown/editing/editor-commands.ts:64`). Diffs are Orca's own components over the `diff` library (`mobile/src/source-control/review/diff-state/mobile-diff-line-changes.ts:1`), with `lowlight` for colouring (`mobile/src/files/session-documents/mobile-lowlight-registry.ts:1`). Git history is a list (`mobile/src/source-control/history/MobileGitHistoryList.tsx`).

## 7. Usage

- **Has it:** Yes, two separate things: account limits and token/cost statistics. Also a context-window meter per chat.
- **Where:** "The host that holds the agent transcripts computes their usage; clients only read it." (`src/main/runtime/rpc/methods/host-management/usage-analytics.ts:5`).
- **Recorded:** Statistics come from scanning the harness's transcript files after the fact. There are scanners for Claude, Codex, OpenCode and Muse (`src/main/claude-usage/`, `codex-usage/`, `opencode-usage/`, `muse-usage/`). Claude's are stored in `orca-claude-usage.json` (`src/main/claude-usage/store.ts:87`). A session row holds input, output and cache tokens, project, worktree and **one** model (`types.ts:25-41`; the latest model wins, `usage-aggregation.ts:156`). Daily totals are split by model and project (`types.ts:43-60`). Cost is estimated from a local price table (`docs/site/content/docs/agents/usage-tracking.mdx`, "Estimated cost").
- **Per model within one turn:** Not kept in the chat record. Claude's per-model figures are read only to find the main context window (`src/main/claude/context-usage/claude-context-usage.ts:86-130`). Context facts are saved on turn rows (`src/shared/agent-session/conversation-context/structured-agent-session-context-usage.ts:1`).
- **Account limits:** Per account, with a 14-day local history (`src/main/rate-limits/readings/usage-readings-store.ts:37`).
- **Screens:** Status bar, a usage popover, Settings → Stats, and the phone's Accounts screen (`usage-tracking.mdx`).

## 8. Showing browser automation or computer use

- **Built-in browser:** Yes, one real Chromium pane per worktree. Agents drive it with the CLI, and "its cursor and activity badge appear on the page" (`docs/site/content/docs/browser/overview.mdx`, "Controls").
- **Reaching another device:** The host streams picture frames from Chromium's debugging screencast (`src/main/browser/cdp/debugger/cdp-debugger-channel.ts:231`) as binary frames on the same WebSocket (`src/shared/browser/screencast/browser-screencast-protocol.ts:3`). The viewer acknowledges frames for flow control, can send input, and can receive agent-cursor events (`src/shared/rpc-contract/browser/browser-screencast-params.ts:4-60`). The phone may call it (`src/main/runtime/rpc/server/runtime-rpc-mobile-method-routing.ts:107`) and draws frames as images (`mobile/src/browser/pane-view/MobileBrowserPaneView.tsx:333`).
- **Alternative for desktop clients:** By default a new page in a remote workspace renders on the viewing desktop, with its network traffic routed through the host. "Server (streamed)" is the other choice (`docs/site/content/docs/browser/overview.mdx`, "Remote workspaces", around `:49`).
- **Computer use:** Agents get accessibility trees and screenshot files (`docs/site/content/docs/cli/computer-use.mdx:129-131`). I found **no live view** of the screen (searched "computer" with screencast, live, stream and preview in `src/main/computer`, `src/shared/agent-session` and the chat components).
- **Emulators** stream video (H.264 or MJPEG) over HTTP from a local helper; a paired desktop reaches it through a port forward (`src/main/emulator/paired-emulator-video-url.ts:4-20`). I saw no emulator method in the phone's lists.

## 9. One place for MCP servers, skills, hooks; harness settings; permissions

- **MCP servers:** Yes. "Add an MCP server once in Orca, sign in once, and every agent on that computer or server can use it" (`docs/site/content/docs/agents/mcp-servers.mdx`, description line). Switches exist per agent and workspace. Grok, Cursor, Droid and terminal Antigravity get it written into their own files (`:51`). "Move to Orca" removes entries from harness settings and keeps a backup (`:55`).
- **Skills:** Orca installs and updates skills into the agent folders it detects (`docs/site/content/docs/cli/skills.mdx:78`).
- **Hooks:** I found no "add a hook once for every harness" (searched the docs for add/user hooks). Orca reads each repo's `.claude/` and `.codex/` (`docs/site/content/docs/agents/hooks-memory.mdx:12`) and installs its own status hooks. Plugin hooks apply to terminal agents, and only Claude Code waits for a deny (`docs/reference/plugin-host-api.md:419`).
- **Editing harness settings:** I found no settings editor for harness files. Orca writes them itself (MCP move, status hooks) and can open them as files. The search was limited to the settings components and docs.
- **Permissions:** Yes. There are four app modes: ask, accept-edits, auto, full-access. Which ones an agent offers is one table (`src/shared/agent-launch/permissions/agent-chat-permission-support.ts:11-95`). Claude's mapping is in `src/main/claude/structured/launch/claude-structured-permission-options.ts:15-45`, Codex's (approval policy plus sandbox) in `src/shared/agent-launch/permissions/codex-permission-policy.ts:19-47`, and terminal launch flags in `tui-agent-permissions.ts:5-55`. For ACP agents (the open editor-agent protocol) Orca itself answers approval requests under full access. Pi offers no modes: "Pi asks no approvals" (`agent-chat-permission-support.ts:83`).

## 10. Users, organisations and roles

- **Roles below full control:** Phones have a method allowlist (`src/main/runtime/rpc/server/runtime-rpc-mobile-method-allowlist.ts:4`); paired computers have permission tiers (`src/main/runtime/rpc/callers/rpc-method-permission.ts:4-21`). But "Pairing is not an enterprise read-only or per-repository sandbox" (`docs/site/content/docs/mobile.mdx:71`).
- **More than one person:** Yes, narrowly. The owner can share one bot (a named agent) with teammates by email (`src/main/runtime/rpc/methods/bots-team-shares.ts:60-84`). A teammate signs in with their own device key and sees only that bot's workspaces; each has their own tab list (`rpc-caller-scope.ts:19-32`, `src/main/bots/team-share/teammate-rules.ts:1-25`).
- **Organisations:** Orca Cloud accounts have organisations with a role field (`src/shared/orca-profiles/orca-profiles.ts:44-47`) and team policy for plugins and updates (`orca-cloud-team-policy-schema.ts:24-55`). Managed device policy can require sign-in to an approved organisation (`docs/site/content/docs/managed-configuration.mdx`, "Configuration keys"). I found no organisation roles enforced on the runtime's methods, but did not search exhaustively.
- **Several hosts:** Yes. Desktop: `orca environment add` (`src/cli/specs/environment.ts:54`). Phone: a host list (`mobile/src/host-catalog/`).

## 11. Importing conversations started outside

- **Has it:** Yes. "Orca scans the on-disk session transcripts that supported agent CLIs leave behind" (`docs/site/content/docs/agents/session-history.mdx:8`).
- **Where:** The host (`src/main/ai-vault/`; methods `aiVault.listSessions` and others, also open to phones, `runtime-rpc-mobile-method-routing.ts:75-79`).
- **How:** "Resume" runs the harness's own resume command in a terminal. "Resume in New Chat" adopts the conversation: it reads the transcript into Orca's record before the new session claims the harness's conversation id (`src/main/native-chat/agent-session-wire/acquisition/structured-agent-session-adopted-import.ts:30-90`). Claude "must resume in its original workspace; Codex can resume in another" (`session-history.mdx:52`).

## 12. Parallel sessions in one project

- **Has it:** Yes, Git worktrees: "every task gets its own on-disk copy of the repo via `git worktree`" (`docs/site/content/docs/model/worktrees.mdx:8`; `src/main/git/worktrees/creation/worktree-add.ts:73`). Several sessions can also share one (`--worktree current`), with no file separation then.
- **Where the folder is stored:** The session record holds a `location` with host, WSL distro and workspace id (`src/shared/agent-session/lifecycle/agent-session-record.ts:131,197-222`). A worktree's id is repository id plus path (`src/shared/worktree/id.ts:36`). Floating chats and some adopted ones also pin a `launchDirectory` (`agent-session-record.ts:144-145`). If a pinned folder is gone, the launch is refused (`src/main/runtime/agent-session/launch/agent-session-launch-directory.ts:21-60`).
- **Changing during a session:** I found no method or command that moves a session to another folder (searched `agentSession.*` method names for move, relocate, handoff and workspace; searched docs for "move a chat/session"). The code says "Identity pins location" (`agent-session-record.ts:20`).
- **Harness's stored conversation:** Orca does not move it. Claude files conversations by folder (`src/main/ai-vault/structured-sessions/resume-command-cwd-keys.ts:82-88`), hence the original-workspace rule in area 11. A fork stays in the same workspace (`native-chat.mdx`, "Fork a response").

## 13. Plugins

**What a plugin can contribute** (`docs/reference/plugin-manifest.md:33-54`):
- UI: panels, commands, keybindings, settings, status bar items, custom editors, new file types.
- Appearance and language: themes, terminal themes, icon themes, fonts, syntaxes, language packs.
- Behaviour: events, hooks, VM recipes, MCP servers.
- Reserved and empty: agent harnesses, skills, task sources, connections, sidebar cards.

**Capabilities** (`:254`): workspace read, write and create; agent read and launch; terminal send and read; notifications; own storage, secrets and settings; appearance write; automation read and write; history read.

**Methods** (`docs/reference/plugin-host-api.md:13-56`):
- Workspaces and projects: read context, list, open, rename, create, hide.
- Terminals: create, list, read, send text, focus, close.
- Agents: list, launch, resume, list past sessions.
- Automations: list, create, update, delete.
- Own data: storage, secrets, settings.
- Interface and plumbing: notifications, open link, save file, status bar, editor open and typography, built-in actions, appearance, panel-to-worker requests, events.

**The four questions:**
- **Bring a harness:** No. `agentHarnesses` "must be empty until their format is defined" (`plugin-manifest.md:50`); the plan is "declared data" (`:279-283`).
- **Background program sending into a session:** A trusted worker is a separate Node process. It can type into a terminal (`terminal.sendText`, worker only) or launch an agent with a prompt. I found no method that sends into a structured chat, and none that creates a pairing. But the worker "runs Node.js code with full access to your computer" (`docs/site/content/docs/plugins/overview.mdx:60`) and receives `ORCA_USER_DATA_PATH` (`src/main/plugins/workers/parent-process/plugin-worker-env.ts:89`). *Inferred:* it could therefore use the `orca` CLI for both.
- **Panel on the phone:** Not shown. I found no `plugins.*` method in the phone's method files and no plugin panel code in `mobile/`.
- **Tools agents can call:** Yes, through `contributes.mcpServers` (`plugin-manifest.md:49`), which lands in the host's MCP list (`src/main/mcp-servers/mcp-plugin-server-sync.ts:1-3`).

## 14. Installer and updates

- Packaged with electron-builder; updates come through `electron-updater` from GitHub releases (`config/electron-builder.config.cjs:1235-1240`, `package.json:334-335`). The phone can also receive its web interface from the paired desktop without a store update (`docs/site/content/docs/mobile.mdx:73`).
- User data is under Electron's `userData` folder: `profiles/<id>/profile-state.db` (`src/shared/orca-profiles/profile-state-storage-paths.ts:3-14`), with chats in `agent-session-domain.db` (`src/main/native-chat/agent-session-journal/database/journal-host-database.ts:24`).

## 15. Reaching the host without a VPN

- Orca Relay: host and phone each open an outbound WebSocket, and the relay "splices frames between them" (`cloud/README.md:1-7`). It needs an Orca sign-in (`docs/site/content/docs/mobile.mdx:58`).
- The traffic is end-to-end encrypted: "a splice carries only end-to-end encrypted frames" (`cloud/apps/relay-edge/src/slot-census.ts:4`; host crypto in `src/shared/remote-runtime/e2ee/node/e2ee-crypto.ts`). I did not audit what metadata the relay sees.

## Not opened or not certain

**Skipped or only partly read**
- The relay server's frame handling and the Orca Cloud webhook and connector service.
- The computer-use native helpers, so I cannot say whether they draw anything on screen for the person.
- The Git graph, Monaco setup and most of the Tiptap editor beyond their presence.
- The usage scanners for Codex, OpenCode and Muse; only Claude's record shape was opened.
- Orchestration's task database, gates and federation internals.
- How worktrees are removed or cleaned up.

**Inferred, not shown directly**
- That a plugin worker can send into chats or create a pairing through the CLI (area 13).
- That per-model detail within a turn is lost from the chat record (searched the journal types for usage and cost fields; transcripts keep per-response models, which the daily totals use).
- That the web client draws MCP Apps: from the web-specific branches in the frame code.
- That the phone lacks emulator video and plugin panels: from searches that found nothing.

**Earlier research files**
- The architecture file describes the phone as React Native plus "web pages the Host can deliver". This understates it: the session and files screens mount only the desktop-delivered web page. Its native React Native screens are things like the host list, pairing and settings (inferred from the `app/` route files, not each opened).
- "Tools for agents: command-line program plus skills" is incomplete: there is also system-prompt text, and MCP servers from the user and plugins (though none exposing Orca's own functions).
- The plugin contribution list there omits terminal themes and icon themes.
- I did not re-check the earlier live observations of the installed app (for example the plugin re-enable dialog).

**A docs and code disagreement to watch:** autosave (area 6).
