<!-- Scout report for the ticket "Does the architecture leave room for the rest of the vision" (https://github.com/DanielMulec/DM_Bench/issues/13). Read in the clone, nothing run, written on 25 December 2026. Unreviewed: the ticket's resolution says which lines were opened again. -->

# How T3 Code handles fifteen feature areas

Read from `references/t3code` at commit fa1b6d7f. Nothing was run, so every statement describes what the code or T3's docs say. Paths are relative to that clone. Words used: the **server** is T3's host program; a **thread** is a session; a **provider** or **adapter** is a harness integration; an **environment** is one server as a client sees it.

The base fact for all areas: desktop window, web and phone use the server over authenticated RPC, and the desktop's bundled server is no exception. "its renderer follows the same boundary" (`docs/internals/01_architecture.md:6`).

## 1. Outside bots controlling the app

- **Has it.** The server has an MCP endpoint at `/mcp` for outside agents (Claude Code or Codex in a terminal, ChatGPT), plus a command line, `t3 thread start|send|show|list|configure|settle`.
- **Where:** in the server. The CLI is itself an MCP client: it issues itself a temporary full-access session and calls `/mcp` (`apps/server/src/cli/thread.ts:303`, `:316`).
- **How:** a bot can read projects and threads, launch, message and stop threads, manage pull requests and follow events (poll, stream or webhook). It signs in with OAuth (PKCE), and the user approves it as Read only or a permission level from Supervised to Full access, for 30 days (`docs/user/outside-agents.md:32-34`). Cloud assistants need T3's tunnel service, T3 Connect (`:9`). Tools that act *as* a running thread (`delegate_task`, `html_render`, `preview_*`, `device_*` and others) are refused to outsiders (`:38`).
- **Same functions as the clients?** The same orchestrator underneath, through a separate front door. Clients send commands over WebSocket (`apps/server/src/ws.ts:3296`); MCP tools go through `apps/server/src/mcp/OrchestratorMcpService.ts` into the same thread-management and launch services.
- **Proof:** a bearer token checked per request (`apps/server/src/mcp/McpHttpServer.ts:443`); requests with a browser `Origin` are refused (`:503`). Outside clients get only the orchestration, worktree and pull-request capabilities (`apps/server/src/auth/McpOAuth.ts:661`).

## 2. Tools the app gives to the harnesses it runs

- **Has it.** Mainly an MCP server named `t3-code`, added per session, plus instructions in the prompt. "Inject the thread's authenticated MCP server so agents can reach T3 tools" (`docs/internals/03_providers.md:75`).
- **Where:** in the server.
- **How it is handed over:** Claude gets it in the SDK's `mcpServers` with a bearer header (`apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:3247-3257`); Codex as config overrides (`apps/server/src/orchestration-v2/Adapters/CodexAdapter.ts:1947-1977`); Cursor, OpenCode, Muse and ACP agents as URL plus header. Pi has no MCP path, so T3 writes a Pi extension that calls the endpoint and registers each tool (`packages/provider-pi/src/server/mcpExtension.ts:692`, `packages/provider-pi/src/server/mcpInjection.ts:298-326`). Instructions go into the system prompt, or, for ACP agents which have none, into the first prompt (`packages/provider-core/src/server/orchestrationInstructions.ts:117`).
- **Other routes:** if an ACP agent accepts the server but shows no tools, it is told to call them from its shell with `acp-mcp-call` (`packages/provider-core/src/server/orchestrationInstructions.ts:99`; environment variables at `packages/provider-acp/src/server/adapter.ts:1215-1233`). Device work adds an `agent-device` shim to `PATH` (`apps/server/src/device/AgentDeviceShim.ts:229`). One skill, `skills/t3-workflows`, is copied by the user by hand (`docs/user/workflows.md:15`).
- **Tool groups** (under `apps/server/src/mcp/toolkits/`):
  - Delegation and thread control: `delegate_task`, `task_status`, `t3_thread_send`, `t3_thread_wait`, scheduling, secret requests, linked machines (`apps/server/src/mcp/toolkits/orchestrator/tools.ts:86-391`).
  - Thread organising: pin, snooze, queue, configure, search (`apps/server/src/mcp/toolkits/thread/tools.ts:47-279`).
  - Projects and launching (`apps/server/src/mcp/toolkits/project/tools.ts:93-271`); worktrees (`apps/server/src/mcp/toolkits/worktree/tools.ts:31-66`).
  - Pull requests and CI (`apps/server/src/mcp/toolkits/pullRequests/tools.ts:407-1030`); issues (`apps/server/src/mcp/toolkits/issues/tools.ts:242-376`).
  - Browser `preview_*` (`apps/server/src/mcp/toolkits/preview/tools.ts:62-229`); phones and simulators `device_*` (`apps/server/src/mcp/toolkits/device/tools.ts:32-90`).
  - Visuals and messages: `html_preview`, `html_render` (`apps/server/src/mcp/toolkits/html/tools.ts:33`), `send_to_user` (`apps/server/src/mcp/toolkits/message/tools.ts:13`), attachments.
  - The app itself: environment settings and MCP servers, theme, phone widgets, workflows, feedback.
- **Tied to the session:** each credential is a random token the server maps to thread id, provider session id and provider instance (`apps/server/src/mcp/McpSessionRegistry.ts:129-160`). It stops working after 24 idle hours unless T3 refreshes it (`:75`).

## 3. Sessions talking to each other, and subagents across harnesses

- **Has it.** `delegate_task` starts a child thread on any provider and model, optionally in its own worktree or on a linked machine. `t3_thread_send` messages any thread within the sender's permissions (modes: auto, queue, steer, restart).
- **Where:** in the server; the child is a normal thread that the user can open and type into (`docs/user/subagents.md`). Provider-native subagents are shown read-only.
- **Long children:** the default is asynchronous. The answer arrives later as a server-created message, queued after the parent's active turn (`completionWake`, `apps/server/src/mcp/OrchestratorMcpService.ts:3595-3598`; delivery check in `apps/server/src/orchestration-v2/Orchestrator.ts:9378-9388`). That message carries the results up to 16,000 bytes (`apps/server/src/orchestration-v2/Orchestrator.ts:1186-1215`, `:9540`); Codex gets only "Read the result with task_status" (`apps/server/src/orchestration-v2/NotificationMailbox.ts:12-16`, `:56`).
- **Tool time limits** are handled explicitly. `mode:'wait'` and `t3_thread_wait` block 30 seconds by default, 45 at most: "Return recoverable handles before common MCP client timeouts and T3 Connect's ~100 s idle drop" (`apps/server/src/mcp/threadAccess.ts:393-395`). A wait that times out or is interrupted switches the task to wake the parent later (`apps/server/src/mcp/OrchestratorMcpService.ts:2515`).
- Claude and Codex get a 65-minute tool timeout for the `t3-code` server, because a secret request can wait an hour (`apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:3220-3221`, `apps/server/src/orchestration-v2/Adapters/CodexAdapter.ts:1835-1836`). Codex gets `delegate_task` and `t3_thread_wait` a second time as direct-only tools, because in its Code Mode the model kept polling (`apps/server/src/orchestration-v2/Adapters/CodexAdapter.ts:1967-1977`).
- A child can never have more permission than its parent (`apps/server/src/mcp/delegatedTaskModes.ts`).

## 4. Interfaces an agent produces inside the conversation

- **Has it, three kinds.**
- **HTML visuals.** The agent passes a finished HTML page to `html_render`; `html_preview` first renders it in a headless Chromium and returns a screenshot. Web shows it in an iframe with `sandbox="allow-scripts allow-forms"` and no same-origin access (`apps/web/src/components/files/BrowserDocumentFrame.tsx:543-548`); the phone loads it in a `react-native-webview` (`apps/mobile/src/features/threads/HtmlRenderWebView.tsx:147`). What I found it sends back is size, theme, link, image and key messages (`packages/shared/src/htmlRender.ts:309-433`); I found no way for it to message the agent.
- **MCP Apps** from third-party MCP servers. HTML in a sandboxed frame (`apps/web/src/components/chat/McpAppFrame.tsx:551-557`), on the phone a WebView holding a relay page with that iframe inside (`apps/mobile/src/features/threads/mcpAppRelayDocument.ts`). Clicks come back over JSON-RPC: `tools/call`, `ui/message`, `ui/open-link` and others, handled once in shared client code (`packages/client-runtime/src/mcpApps/host.ts:227-400`). "T3 Code asks before an MCP app runs non-read-only server tools, posts messages to the thread" (`docs/user/html-renders.md:18`). The server runs the tool call through the thread's live agent session, so the session must be running (`apps/server/src/mcpApps/McpAppRequests.ts:90-160`, `docs/user/html-renders.md:19`).
- **Home-screen widgets** are data drawn natively: "a widget never runs code" (`packages/contracts/src/homeWidget.ts:12-13`). Buttons open a URL, send a prompt or run a scheduled task. Behind a feature flag (`docs/user/home-screen-widgets.md`).
- **App previews** are the built-in browser, area 8.

## 5. Views other than the conversation

- **Has it in part.** The web thread sidebar is what tells you who needs you: Pending Approval, Awaiting Input or "Needs you", Guest Request, Working (`apps/web/src/components/Sidebar.logic.ts:1262-1320`). The phone's home screen is also a thread list (`apps/mobile/src/features/home/HomeScreen.tsx`); I did not check its labels. Separate pages exist for Pull requests, Issues, Usage and Workflows (`apps/web/src/routes/`). Workflows has its own "Needs you" list (`apps/web/src/components/workflows/WorkflowInbox.tsx`).
- **Not found:** a board or a today/dashboard page. I searched `kanban|inbox` in `apps/web/src` and `docs/`; "inbox" means the sidebar. The `/` route opens a new draft (`apps/web/src/routes/_chat.index.tsx:47`).
- **Where it syncs:** in the server (`apps/server/src/issue/IssueService.ts`, `apps/server/src/pullRequest/`). Trackers: GitHub, GitLab, Forgejo, Bitbucket, Azure DevOps and others, Linear, Jira.
- **Credentials:** from the host's CLI logins (`gh`, `glab`), environment variables, or tokens saved in settings. "authenticate on the machine running your T3 Code server" (`docs/user/source-control.md:7`). Linear and Jira connections use the server's secret store (`apps/server/src/issue/IssueTrackerConnections.ts:63`).
- **Agent control:** yes, through the issue, pull-request, thread-organise and theme tools. Inside a conversation: linked issues and PRs open in the side panel beside it (`apps/web/src/components/chat/RightPanelSurfaceContent.tsx:367`). I found no inline board or view.
- **Push** notifications to the phone need T3 Connect (`docs/user/mobile-notifications.md:7`).

## 6. Code editor, Markdown editor, diffs and Git history

- **Has it.** The web editor and diff views use `@pierre/diffs`, not Monaco or CodeMirror (editor from `@pierre/diffs/edit`, `apps/web/src/components/files/FilePreviewPanel.tsx:1005-1009`). Tiptap is used for the composer (`apps/web/package.json:47-53`). Markdown files have a rendered preview, with clickable task lists, and source editing; I found no rich Markdown file editor.
- **Path:** reading, writing and Git all go through the host connection (`projects.writeFile`, `git.runStackedAction`, `review.getBranchCommits`; `packages/contracts/src/rpc.ts:551`, `:613`, `:617`). I saw no file or Git method among the desktop-only IPC files in `apps/desktop/src/ipc/methods/`.
- **Unsaved text** lives in the client's memory and is autosaved after 500 ms (`apps/web/src/components/files/fileSaveSessions.ts:211`). "Dirty contents must survive a closed preview" (`apps/web/src/components/files/projectFilesQueryState.ts:41`). I inferred that it does not survive an app restart. A write can name the revisions it may replace and fails if the file changed on disk (`packages/contracts/src/project.ts:566-570`).
- **History:** a list of the latest 100 local commits in the web Diff pane (`apps/server/src/vcs/GitVcsDriverCore.ts:186`). No graph found, and the phone does not call that method.
- **Phone:** no code editor found. Files and diffs are for reading (the one file write I saw saves a proposed plan, `apps/mobile/src/features/threads/ProposedPlanCard.tsx:46`), with review comments and Git commit and branch sheets (`apps/mobile/src/features/threads/git/`). Diffs and source use T3's own native modules (`apps/mobile/modules/t3-review-diff`, `t3-source-text`). Wrapped or selectable text uses a JavaScript fallback, which for text selection can show a WebView holding plain HTML that T3 generates, with no editor library in it (`apps/mobile/src/features/files/SourceFileSurface.tsx:388-390`).

## 7. Usage

- **Has it, as two separate records.**
- **The Usage screen** (web, phone, `t3 usage`) does not come from T3's session record. The server scans each harness's own history files, with the user's permission per agent (`docs/user/usage.md:13`, `apps/server/src/usage/UsageService.ts:116`), and keeps a cache file (`apps/server/src/usage/usageScanCache.ts:22`) for 92 days by default. It breaks down by day or hour, provider and model, with tokens and estimated API-equivalent cost. The data shape has no thread or project field (`packages/contracts/src/usage.ts`).
- **The session record** keeps per turn the context fill and the main agent's token totals, a list of model names, and one lump `otherUsage` for subagents and compaction (`packages/contracts/src/providerRuntime.ts:55-84`, `packages/contracts/src/orchestrationV2.ts:1549-1575`).
- **No per-model breakdown inside a turn is kept.** Claude's per-model figures are held only to compute growth and are summed (`apps/server/src/provider/ClaudeTurnTokenUsage.ts:128-148`).
- **Account limits** appear pooled on Usage → Limits and on the thread's details card (`docs/user/usage.md`, "Subscription limits").

## 8. Showing browser automation or computer use

- **Has** a built-in browser and live phone/simulator screens. **No** live view of the computer's own screen for an agent: searching `computer use` found only labels for harness tools. "SnapShot" captures a window for the user to attach (`docs/user/snap-shot.md:3`).
- **Where:** the server drives a headless Chromium, or desktop-app tabs through a relay to the app's debugger (`apps/server/src/preview/DesktopBrowserChannel.ts`).
- **Picture to other devices:** JPEG frames from Chrome's screencast (`apps/server/src/preview/ServerBrowser.ts:3809-3825`) over a dedicated WebSocket, `/api/preview-stream`, separate from the RPC socket (`apps/server/src/preview/ServerBrowserStream.ts:31`). The viewer acknowledges frames; a slow link gets one in flight and only the newest waiting (`apps/server/src/preview/ServerBrowserStream.ts` around `:165-185`). About 30 fps at most (`apps/server/src/preview/ServerBrowser.ts:137-139`).
- **Clients:** web draws them itself; the phone uses a WebView running T3's own canvas script (`apps/mobile/src/features/browser/PreviewStreamWebView.tsx:354-393`). The user can "Take control" and type (`docs/user/browser.md:32`). The desktop can instead load a remote host's dev server locally through a tunnel.
- **Simulators and Android:** video is proxied through the server as MJPEG, AVCC or WebRTC signalling (`apps/server/src/device/DeviceHubProxy.ts:29-43`, `docs/user/devices.md:34`). I did not check whether WebRTC media itself bypasses the server.

## 9. One place for MCP servers, skills and hooks; harness settings; permissions

- **MCP servers: yes.** Added once in Settings → Tools or `settings.json`, per environment or project, or by an agent with `t3_mcp_server_update`. Secrets go to a secret store. A server-side gateway signs in to OAuth servers and starts command servers on demand (`docs/user/tools.md`). Muse and Pi do not get them yet (`:113`). Servers found in a harness's own config can be copied in; "T3 Code never changes those files" (`:17`).
- **Skills:** can only be hidden, and only on Claude, Codex and OpenCode (`:119`). I found no adding of skills.
- **Hooks:** no central place found (searched `hook` in the tool and settings contracts and settings screens).
- **Editing harness settings files:** not found.
- **Permissions: yes.** Four modes (Supervised, Auto-accept edits, Auto, Full access) plus plan mode. Each adapter maps them itself: Claude (`apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:4264-4325`), Codex approval policy and sandbox (`apps/server/src/orchestration-v2/Adapters/CodexAdapter.ts:861-900`), ACP agents by T3 answering their requests (`packages/provider-acp/src/server/clientPolicy.ts:257-308`), Pi through T3's extension (`packages/provider-pi/src/server/mcpExtension.ts:622`). The internals doc says "do not fake a mode by auto-answering approvals in T3" (`docs/internals/03_providers.md:47-49`), yet the ACP path does answer them. An administrator can cap the mode (`docs/user/managed-policy.md:3`).

## 10. Users, organisations and roles

- **No user accounts or organisations on a host** that I found. I searched `organization|team|role` in the auth, environment and relay contracts; "organization" is only the name on a managed policy. Messages record `createdBy` as user, agent or system, not which person.
- **Scopes below full control: yes.** 17 grantable scopes per device session (read, operate, settings, terminal, files and so on; `packages/contracts/src/auth.ts:31-82`). The docs warn that operate or terminal rights "already grant OS-user execution" (`docs/internals/04_environment-auth.md:18`).
- **Guest links** (Labs): one thread shared to a browser for 24 hours; guest messages wait for the owner's approval (`docs/user/guest-links.md`).
- **Several hosts: yes.** Clients list many environments; signing in to T3 Connect adds every one on the account (`docs/user/remote-access.md:11`). Hosts can also be linked to each other so agents work across them.

## 11. Importing conversations started outside the app

- **Has it** for Claude Code, Codex and Pi (`packages/contracts/src/agentSessions.ts:5`), from the Welcome page or project settings; ACP agents that support it offer "List sessions" (`docs/user/providers-acp.md:30`).
- **Where:** the server scans the harness folders (`apps/server/src/project/AgentSessionScanner.ts`, `apps/server/src/project/AgentSessionImporter.ts`).
- **How:** it copies the first prompt and recent visible messages, up to 200, without tool activity or attachments (`docs/user/welcome-page.md:47`). It stores the harness's own session id (for Pi the file path), so the next message can resume natively (`apps/server/src/project/AgentSessionImporter.ts:266-286`, `:418-430`).

## 12. Parallel sessions in one project

- **Has it:** Git worktrees per thread. "threads sharing a checkout share its branch, so T3 Code blocks branch switches while one is running" (`docs/user/thread-sidebar.md:3`). Checkpoints are hidden Git refs.
- **Where the folder is stored:** `worktreePath` on the thread; empty means the project's checkout (`packages/contracts/src/orchestrationV2.ts:622-623`). The running provider session records its own working directory.
- **Can it change:** yes. The agent can call `t3_worktree_handoff` once (from the checkout into a new worktree; `apps/server/src/mcp/toolkits/worktree/tools.ts:31`), and the user can "Move to project…", which keeps the conversation while files stay behind (`docs/user/thread-sidebar.md:33`). The server detaches the session, reason "Workspace changed" (`apps/server/src/orchestration-v2/Orchestrator.ts:7160-7200`), and the next turn reopens the same native conversation in the new folder (my inference; the transition policy classes a folder change as restart-and-resume, `apps/server/src/orchestration-v2/ProviderSessionTransitionPolicy.ts:52`, `:70-71`).
- **The harness's stored conversation:**
  - **Pi:** session files remember their folder, so T3 forks the file into the new one. "CLI --fork uses Pi's own session format and sets the destination cwd" (`packages/provider-pi/src/server/adapter.ts:3297-3298`, `:3888-3894`).
  - **Codex:** resumed by id with the new folder passed in (`apps/server/src/orchestration-v2/Adapters/CodexAdapter.ts:1980`).
  - **Claude:** resumed by id with the new folder. I saw no code that moves the transcript. For forks a comment says "A moved project still has its transcript under the original cwd. Let the SDK find the session by ID" (`apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:19169-19170`). If Claude answers "No conversation found", the resume is failed into a fresh session (`:6955-6957`).
  - ACP agents: not checked.

## 13. Plugins

- **No plugin system**, confirmed. "Architecture overhauls (extensions, plugins, new connection methods)" are auto-closed (`CONTRIBUTING.md:27-28`), and the vouched-contributor exception does not cover them (`:69-73`).
- **Workflows (Labs, off by default):** TypeScript files in `~/.t3/workflows/`, hot-reloaded. They run durably and can launch agent threads, run code, sleep, ask the user, and trigger on schedules, webhooks, issues and PRs (`docs/user/workflows.md`). They are loaded by `import()` **inside the server process** (`apps/server/src/workflows/WorkflowRuntime.ts:167-189`); I saw no sandbox. Saving them from the app requires terminal access (`docs/user/workflows.md:16`).
- **Other user code:** project scripts (`t3.json`) run on the host; a desktop **custom frontend** replaces the whole UI and "runs with your desktop permissions" (`docs/user/custom-frontends.md:5`).
- **Adding a harness without changing T3: yes, if it speaks ACP.** Any agent in the ACP Registry, or "any local ACP-compatible command" entered with a path and arguments (`docs/user/providers-acp.md:3`, "Add an agent"). Native adapters are a compile-time list (`apps/server/src/provider/builtInDrivers.ts:31`).

## 14. Installer and updates

- Desktop: `electron-builder` (dmg, NSIS, AppImage; `scripts/build-desktop-artifact.ts:169-179`); server and CLI: install script or `npx t3`.
- Updates: `electron-updater` from GitHub releases; the app can also update background services and harnesses, and `t3 update` does it on a host (`docs/user/updating.md`).
- Data: `~/.t3/userdata/` (SQLite `statev2.sqlite`, settings, attachments; `apps/server/src/config.ts:152-170`).

## 15. Reaching the host without a VPN

- **T3 Connect:** Clerk accounts, a relay for linking, and a Cloudflare tunnel per host. "the relay Worker is not in the data path" (`docs/internals/06_t3-connect.md:5`); webhooks are the exception.
- Encryption is per hop only: "Confidentiality is the TLS of each network hop" (`:76`). So Cloudflare's edge can read the traffic (my inference).
- DPoP keys bind sessions to devices, with optional approval of new devices (`:68-74`).

## Not opened or not certain

**Skipped or only partly read**
- ACP, OpenCode, Cursor, Muse, Kiro and Antigravity adapters: only their MCP hand-over lines, if at all.
- The second phone app, `apps/mobile-nitro`: I only saw that it has its own HTML and MCP App WebViews.
- Issue and pull-request sync logic, caching and polling; the Linear and Jira packages.
- The device streaming helpers, the desktop preview code, and the relay under `infra/relay`.
- Most tool handlers. Tool groups come from their declarations.

**Inferred**
- Cloudflare seeing plaintext (15).
- That a moved thread reopens the same native conversation (12): from the detach code, the transition policy and the adapters, not traced end to end.
- Unsaved editor text being lost on restart (6).
- Desktop-app browser tabs being streamed to phones (8): from the desktop relay, the frame-rate comment naming "desktop one", and `docs/user/remote-access.md:80`.
- Whether Claude actually finds a conversation after its folder changes (12) depends on Claude Code and was not determined.
- "Not found" for boards, user accounts, central hooks and settings-file editing rests on the named searches.

**Earlier research files**
- The modules file says "`html_preview` / `html_render` show a finished HTML page inline". Only `html_render` shows it; `html_preview` returns a screenshot to the agent (`apps/server/src/mcp/toolkits/html/tools.ts:33-34`).
- The architecture file's table says Pi is offered permissions by a T3 extension and ACP by T3 answering requests; both hold. I did not re-check its pairing lifetimes, line counts or other figures.
