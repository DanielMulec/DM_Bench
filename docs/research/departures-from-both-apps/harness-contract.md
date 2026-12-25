# Departures from both apps: Driving a Harness

Area: ADR 0002, ADR 0003, ticket 5 "The contract between DM Bench and a harness" (points 1 to 14), ticket 17 "What the vendors' sign-in terms let DM Bench do" (points 1 to 3).
Paths are relative to the app's clone (`references/t3code` or `references/orca`). Nothing was run: everything was read in code or in a design note.

Words used below: a **harness** is a coding agent program such as Claude Code or Codex; an **adapter** is the part of an app that talks to one harness; a **Session Item** is one thing shown in a chat; a **Turn** is one stretch of the harness working. A **design note** is a document in the app's clone, as opposed to its code.

## 1. Count

One entry per decision, 69 entries in all.

- both: 40
- T3 Code only: 4
- Orca only: 7
- mix: 0
- neither, solved differently: 13
- neither, not in the apps: 0
- no decision to compare: 5

Departures (everything that is neither "both" nor "no decision"): 24.

## 2. The departures

Ordered by how much of DM Bench would be built differently if the decision changed to what the apps do, largest first. The order is my own judgement (inferred). Statements about the apps were read in code, or in a design note where marked or where the path is a `docs/` file.

### 1. ADR 0002 and ticket 17 "What the vendors' sign-in terms let DM Bench do", point 1: DM Bench never handles sign-in; the user signs in inside the harness itself

- **DM Bench:** it runs the harness and uses whatever the harness is signed in with. It never handles sign-in; offering a vendor's sign-in from DM Bench was considered and rejected (ADR 0002, "Considered Options").
- **T3 Code:** offers sign-in from its own screens. For Claude it starts the harness's own login command and passes the code along. `apps/server/src/provider/ClaudeAuth.ts:22-23`: "Sign-in runs the unmodified `claude auth login` and only passes the one-time code from claude.ai" / "to its stdin." (stdin: the program's text input). `apps/server/src/provider/ClaudeAuth.ts:246`: `const child = yield* spawnClaude(["auth", "login", `--${methodId}`], env, directory).pipe(`. For one kind of Codex connection it runs a sign-in of its own with OpenAI, under its own name: `apps/server/src/provider/CodexChatGptAuth.ts:682`: `: { agent_name_hint: "T3 Code" }),`. For Pi the user signs in in a terminal (`docs/user/providers-pi.md:8`: "Run `pi` and `/login` in a terminal on the server").
- **Orca:** offers sign-in and keeps several accounts side by side. `src/main/claude-accounts/sign-in/claude-login-session.ts:72`: "dependencies.runCommand(['auth', 'login', '--claudeai'], folder, LOGIN_TIMEOUT_MS, {". `src/main/codex-accounts/login/codex-login-session.ts:292`: "const loginArgs = deviceAuth ? ['login', '--device-auth'] : ['login']". `docs/site/content/docs/agents/codex-hot-swap.mdx:11` (design note): "Click **Add Account** and finish the Codex sign-in in your browser."
- **Class:** neither, solved differently. Both put a sign-in button in the app. Mostly the harness's own login does the signing in; the app starts it and carries it through (read in code).
- **What forced it:** a sentence of `VISION.md`, line 114: "As our app is using Codex CLI, Claude Code, Antigravity, Pi etc. and doesn’t access subscriptions or API Keys directly in any way, shape or form, I want our app to be able to access whatever the user has connected." The ADR also gives the vendors' terms as the reason for rejecting the alternative.
- **Following the apps would be:** DM Bench has sign-in screens that start each harness's own login (and can manage several accounts), so the user never needs a terminal to sign in (inferred).

### 2. ADR 0002, ticket 5 "Carried over from ADR 0002" and ticket 17: a Harness Adapter never reads, stores or forwards a credential

- **DM Bench:** no Harness Adapter touches a password, key or sign-in token.
- **T3 Code:** reads, stores and passes on credentials in some places, though not in its Claude sign-in itself (`apps/server/src/provider/ClaudeAuth.ts:23`: "T3 Code never reads, stores, or sends Claude's credentials"). It stores the tokens of its own ChatGPT connection (`apps/server/src/provider/CodexChatGptAuth.ts:311`: `Effect.flatMap((json) => store.set(new TextEncoder().encode(json))),`). It reads Claude Code's sign-in token to ask Anthropic about usage resets, though not on macOS (`apps/server/src/provider/claudeResetCredits.ts:199`: `if ((yield* HostProcess.Platform) === "darwin") return undefined;` and `:201`: `const credentials = yield* readJson(Credentials, path.join(configDir, ".credentials.json"));`). Antigravity API keys are kept by T3 Code (`docs/user/providers-antigravity.md:30`: "API keys are stored outside `settings.json`"), and a Codex API key can be pasted in (`docs/user/providers-codex.md:11`: "Pick **API key** as the sign-in method and paste your key.").
- **Orca:** reads Claude Code's sign-in token, also from the macOS Keychain (the system's password store), to show usage limits. `src/main/rate-limits/providers/claude/claude-oauth-credentials.ts:140`: "const contents = await readActiveClaudeKeychainCredentialsStrict(configDir, batchAliases)". `docs/site/content/docs/agents/usage-tracking.mdx:39`: "When polling is enabled, Orca uses the token from your existing Claude Code login." A setting turns this off (`usage-tracking.mdx:33`). It also writes a saved Antigravity login back into that harness's store (`docs/site/content/docs/agents/antigravity-accounts.mdx:17`, design note: "Orca writes that login into `agy`'s own credential store").
- **Class:** neither, solved differently.
- **What forced it:** a sentence of `VISION.md`, line 114 (quoted above: "doesn’t access subscriptions or API Keys directly in any way, shape or form").
- **Following the apps would be:** DM Bench may read and keep harness credentials where a feature needs it, mainly usage limits and account switching (inferred). Fact to weigh: Anthropic's page says developers "may not collect, store, or intermediate Claude.ai credentials or session tokens" (`references/snapshots/2026-12-24/claude-code-control/legal-and-compliance.md:63`, read).

### 3. Ticket 5, point 4: always the installed harness, never a copy DM Bench ships or installs

- **DM Bench:** for every harness and every user, DM Bench runs what the user installed. If it is missing, DM Bench does not install it.
- **T3 Code:** installs harnesses. `docs/user/providers-claude.md:7` (design note): "T3 Code installs Claude Code with Anthropic's installer if it is missing, then starts Claude Code's own sign-in." `docs/user/providers-codex.md:7`: "T3 Code installs the Codex CLI if it is missing". For Antigravity it can download a runtime of its own (`docs/user/providers-antigravity.md:7`: "If Google's installer fails or your platform has none, T3 Code downloads its managed runtime instead."). A `agy` already on the computer is preferred.
- **Orca:** downloads copies of its own. `src/main/claude/managed-runtime/claude-managed-runtime.ts:1`: "// Orca's own Claude Code follows the user's Claude update channel; chats prefer the user's own install."
- **Class:** neither, solved differently. Both use the user's install when there is one, and both can install or download one when there is not.
- **What forced it:** nothing recorded. The resolution states the rule without a reason; under "Left for later" it names a guided install screen as "a nice-to-have Daniel named".
- **Following the apps would be:** DM Bench uses the installed harness first and offers to install it (or its own copy) when it is missing (inferred).

### 4. ADR 0003 and ticket 5, point 8: a feature a harness lacks is not rebuilt inside DM Bench (rebuilding is a separate decision per feature)

- **DM Bench:** by default it does not imitate what a harness cannot do, and hides the control.
- **T3 Code:** rebuilds several. Fork where a harness has none: `docs/internals/03_providers.md:44-46`: "Turn off fork, rollback, steering, or" / "subagent capabilities the provider lacks so orchestration degrades cleanly (for example, portable" / "context handoff for forks)." Rewind for ACP harnesses by starting a new conversation: `packages/provider-acp/src/server/adapter.ts:13501`: "const replacement = yield* startFreshSession(" (inside `rollbackThread`). Approvals for Pi by an extension it loads into Pi: `packages/provider-pi/src/server/mcpExtension.ts:636`: "const approved = await ctx.ui.confirm(".
- **Orca:** rebuilds several too. `src/main/acp/session/acp-structured-agent-definitions.ts:35-37`: "// ACP has no stable rewind or goal methods: Orca rewinds into a fresh session." / "rewind: true," / "portableRewind: true,"; `:41`: ": { fork: 'portable' as const }),".
- **Class:** neither, solved differently.
- **What forced it:** nothing recorded. The record's words: "DM Bench does not imitate what a harness cannot do. Rebuilding one inside DM Bench is a separate decision per feature, made when that harness is built." Daniel confirmed the display rules below; no words of his on the rule against imitating are quoted.
- **Following the apps would be:** where a harness lacks fork or rewind, DM Bench builds it itself from its own record of the Session, and offers the control (inferred). (Ticket 18 point 8 later made rewind DM Bench's own for every harness.)

### 5. Ticket 5, point 12: DM Bench never answers a request by itself; automatic approval is the harness's own permission mode

- **DM Bench:** every request the harness raises reaches the user.
- **T3 Code:** answers requests itself for ACP harnesses: `packages/provider-acp/src/server/adapter.ts:9164-9166`: "disposition === \"allow\"" / "? selectAutoApprovedPermissionOption(answerableParams)" / ": selectPermissionOptionId(answerableParams, \"decline\");". For Pi its extension decides what needs asking (`packages/provider-pi/src/server/mcpExtension.ts:622-624`: "pi.on(\"tool_call\", async (event, ctx) => {" / "const mode = runtimeMode();" / "if (mode === \"full-access\") return;").
- **Orca:** answers requests itself in full access: `src/main/acp/requests/acp-structured-permission-handler.ts:51-53`: "const allow = request.options.find((option) => option.kind === 'allow_once')" / "if (allow) {" / "return { outcome: { outcome: 'selected', optionId: allow.optionId } }".
- **Class:** neither, solved differently.
- **What forced it:** nothing recorded at this ticket. (Ticket 18 point 7 repeats it; the record there was noted as not being what "like t3code and orca" describes. That ticket is another area.)
- **Following the apps would be:** for harnesses that cannot enforce a permission mode themselves, DM Bench answers their requests according to the mode the user chose (inferred).

### 6. ADR 0003 and ticket 5, point 8: a permission setting the harness does not enforce is never shown as if it did

- **DM Bench:** no permission switch that only looks as if the harness obeys it.
- **T3 Code:** shows the same permission modes for harnesses where T3 Code does the enforcing. `docs/user/providers-acp.md:35-36`: "Registry agents enforce their own sandbox and approval rules [...]. When an agent asks for approval, T3 Code answers according to the thread's [permission mode]". Its code marks such harnesses as enforced at T3 Code's end (`packages/provider-pi/src/server/capabilities.ts:4`: `runtimePolicy: { enforcement: "client-boundary" },`), and no use of that mark was found in the web or phone app. It also lists "Auto" for OpenCode (`packages/provider-opencode/src/server/status.ts:913`: `supportedRuntimeModes: ["approval-required", "auto-accept-edits", "auto", "full-access"],`) while its docs say such harnesses "fall back to asking" (`docs/user/permission-modes.md:34`). Its own rule reads the other way: `docs/internals/03_providers.md:47-48`: "**Never emulate missing permission modes.** Expose only modes the provider enforces natively; do" / "not fake a mode by auto-answering approvals in T3."
- **Orca:** shows permission modes for ACP harnesses that Orca enforces by answering their requests. `src/shared/agent-session/capabilities/agent-session-capabilities.ts:29-30`: "provider enforces its launch permission setting; orca answers emitted requests by the session setting. Provider settings still control when requests are emitted, so this is not sandboxing." / "approvalEnforcement: 'provider' | 'orca'". For Pi it offers none.
- **Class:** neither, solved differently (judgement call, see part 6).
- **What forced it:** nothing recorded for the sentence. Daniel's quoted words on point 8 ("show as unavailable") are about showing a missing feature.
- **Following the apps would be:** DM Bench may offer a permission mode that DM Bench itself carries out by answering the harness's requests (inferred).

### 7. ADR 0003 and ticket 5, point 6: no code outside a Harness Adapter checks which harness is running

- **DM Bench:** a fixed rule; the interface only draws what the adapter declares.
- **T3 Code:** writes the same rule down and does not keep it. `docs/internals/03_providers.md:5`: "clients read declared capabilities, never provider names." Against it: `apps/server/src/orchestration-v2/IdleCompaction.ts:112`: `providerThread?.driver !== "claudeAgent" ||`; `apps/web/src/onboarding/providerReadiness.logic.ts:51`: `if (provider.driver === "claudeAgent") {`. A text search for comparisons with a harness name in the web app, phone app, shared client code and orchestration (adapters and tests left out) found 101 lines in 54 files; not all of them were opened.
- **Orca:** the same. `src/shared/agent-session/capabilities/agent-session-capabilities.ts:1`: "Branch on declared capabilities, not agent names." Against it: `src/renderer/src/components/native-chat/session/options/controls/native-chat-permission-mode-labels.ts:62`: "if (agent === 'antigravity') {". The same search over the interface code (`src/renderer/src`, tests and fixtures left out) found 210 lines in 117 files, not all about structured chat.
- **Class:** neither, solved differently. As a written aim it would be "both"; as built code neither has it (see part 6).
- **What forced it:** nothing recorded for the rule itself. `VISION.md`, line 39, asks for a modular design ("plug and play, so everything has proper separation of concerns"), but the resolution does not give it as the reason.
- **Following the apps would be:** capabilities are the normal way, and a check of the harness's name is allowed where something does not fit (inferred).

### 8. Ticket 5, point 6: Harness Options (switch or choice list, with values and current value) carry model, thinking level, permission mode and one-harness settings alike

- **DM Bench:** one list, one shape, for all settings of a harness.
- **T3 Code:** has that shape for harness settings such as thinking level (`packages/contracts/src/model.ts:46-48`: "export const ProviderOptionDescriptor = Schema.Union([" / "SelectProviderOptionDescriptor," / "BooleanProviderOptionDescriptor,"), but model and permission mode are fields of their own with T3 Code's own permission values: `packages/contracts/src/orchestrationV2.ts:619-621`: "modelSelection: ModelSelection," / "runtimeMode: RuntimeMode," / "interactionMode: ProviderInteractionMode,"; `packages/contracts/src/providerPolicy.ts:25-29`: `export const RuntimeMode = Schema.Literals([` "approval-required", "auto-accept-edits", "auto", "full-access".
- **Orca:** one shape for all of them. `src/shared/native-chat/input/native-chat-session-options.ts:37-41`: "export type SessionOptionDescriptor = {" [...] "category?: 'model' | 'thought_level' | 'model_config' | 'mode'"; the permission mode is an option id (`src/shared/agent-launch/permissions/agent-chat-permission-mode-option-id.ts:1`: "export const AGENT_CHAT_PERMISSION_MODE_OPTION_ID = 'permissionMode'").
- **Class:** Orca only.
- **What forced it:** nothing recorded. (A later decision, ticket 18 point 7, gives DM Bench permission modes of its own; that ticket is another area.)
- **Following the apps would be:** harness settings come as a declared list; whether model and permission mode are part of it is where the two differ (inferred).

### 9. Ticket 5, point 10: a message sent while the harness works is delivered immediately

- **DM Bench:** the message goes straight into the running Turn; no waiting line is decided.
- **T3 Code:** delivers at once by default ("steer" means putting the message into the running turn) and offers a queue as a setting: `packages/contracts/src/settings.ts:598-599`: `followUpBehavior: Schema.Literals(["queue", "steer"]).pipe(` / `Schema.withDecodingDefault(Effect.succeed("steer")),`.
- **Orca:** queues by default: `docs/site/content/docs/agents/native-chat.mdx:104` (design note): "By default, `Enter` queues a message you send while the agent is working as a card above the composer. It sends when the turn ends, unless you **Steer** it into the running turn, edit it, or delete it".
- **Class:** T3 Code only (T3 Code's default; both offer the other behaviour too).
- **What forced it:** nothing recorded.
- **Following the apps would be:** both ways exist, "send now" and "queue for the next turn", with a setting for the default (inferred).

### 10. Ticket 5, point 12: permission, question and plan approval share one channel

- **DM Bench:** all three are Harness Requests that the harness waits on.
- **T3 Code:** permission and question do, plan approval does not. When Claude Code asks to leave plan mode, T3 Code saves the plan as an item and itself refuses the request: `apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:15598`: `if (toolName === "ExitPlanMode") {`, `:15613`: `"The client captured your proposed plan. Stop here and wait for the user's feedback or implementation request in a later turn.",`. The user answers in a later turn.
- **Orca:** one channel for all three. `src/shared/agent-session/journal/agent-session-journal-approval-subject.ts:8-9`: "export type AgentJournalPlanApprovalSubject = {" / "kind: 'plan'", carried by an approval request; every answer goes through `src/main/native-chat/agent-session-wire/providers/structured-agent-session-adapter.ts:300`: "answerPrompt(input: {".
- **Class:** Orca only.
- **What forced it:** nothing recorded.
- **Following the apps would be:** permissions and questions share one channel; for plan approval the apps differ (inferred).

### 11. Ticket 5, point 13: reading the history back is required of every harness

- **DM Bench:** an adapter that cannot read the harness's history back is not complete.
- **T3 Code:** lists it as required (`packages/provider-core/src/server/ProviderAdapter.ts:1101`: "readonly readThreadSnapshot: (") but its Claude adapter does not do it: `apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:19055`: `cause: "Claude V2 adapter does not implement snapshots.",`.
- **Orca:** optional, and may answer that it could not finish: `src/main/native-chat/agent-session-wire/providers/structured-agent-session-adapter.ts:349`: "catchUpGoneRun?(input: StructuredAgentSessionGoneRun): Promise<'incomplete' | void>".
- **Class:** neither, solved differently.
- **What forced it:** nothing recorded. The record calls point 13 "their common core plus resume, change option and read history". (Ticket 25, open, reopens it.)
- **Following the apps would be:** reading history back is something an adapter may or may not manage, and DM Bench's own record stands without it (inferred).

### 12. ADR 0003 and ticket 5, point 1: a harness moves to ACP when its vendor supports ACP natively

- **DM Bench:** until then its adapter speaks the vendor's own protocol.
- **T3 Code:** states no rule to move, and drives two harnesses through vendor libraries although they offer ACP. OpenCode: `packages/provider-opencode/src/server/OpenCodeRuntime.ts:650`: "const args = [\"serve\", `--hostname=${hostname}`, `--port=${port}`];". Cursor: `packages/provider-cursor/package.json:19`: `"@cursor/sdk": "1.7.0",`. Its note says when hand-written adapters are used: `docs/internals/03_providers.md:20-21`: "native" / "`ProviderAdapter` adapters are only for non-ACP protocols."
- **Orca:** drives both through ACP. `src/main/acp/launch/acp-launch-registry.ts:114`: "args: () => ['acp']," (OpenCode); `src/main/cursor/cursor-acp-launch-spec.ts:28`: "args: () => ['--disable-auto-update', 'acp'],". No written rule about moving was found.
- **Class:** Orca only, in practice (judgement call: neither writes it down as a rule; see part 6). T3 Code stays on two vendor libraries.
- **What forced it:** nothing recorded. The record gives the session's reasons against ACP as the contract, none of them Daniel's words.
- **Following the apps would be:** the apps differ; what they share is that a harness is driven over ACP where that is the route chosen for it, and Claude Code, Codex and Pi are driven natively (inferred).

### 13. Ticket 5, point 9 and point 11 ("unknown row"): harness output the adapter does not understand is shown as a plain, collapsed row

- **DM Bench:** nothing the harness says is silently left out of the Session.
- **T3 Code:** an unknown *tool* becomes a general item (`packages/contracts/src/orchestrationV2.ts:2493`: `type: Schema.Literal("dynamic_tool"),`). For other unknown messages no row was found: the Claude adapter handles message types one by one (`apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:13144`: `if (message.type === "prompt_suggestion") {`, and so on) with no catch-all row, and the Codex adapter registers no handler for unknown notifications (`packages/effect-codex-app-server/src/client.ts:73` offers `handleUnknownServerNotification`; the adapter does not call it). That such messages disappear from the Session is inferred from reading, not run.
- **Orca:** keeps and shows them. `src/main/native-chat/agent-session-wire/providers/unhandled-provider-frame.ts:210`: "providerFrame: { provider, kind, payload: bounded }," on a status row, drawn by `src/renderer/src/components/native-chat/messages/rows/NativeChatMessageRow.tsx:367`: "<ProviderFrameRow block={providerFrame} revealChevronOnHover />". It deliberately leaves out kinds it knows to be harmless (`unhandled-provider-frame.ts:133`: "classification === 'suppressed-benign'").
- **Class:** Orca only.
- **What forced it:** nothing recorded.
- **Following the apps would be:** the apps differ; what they share is that an unknown tool is still shown as a tool call (inferred).

### 14. Ticket 5, point 9: the raw message is stored beside that row, and nothing is dropped

- **DM Bench:** the harness's original message is kept in the record.
- **T3 Code:** no raw message is stored with a Session Item. Raw protocol traffic goes to log files that are rotated (`apps/server/src/provider/EventNdjsonLogger.ts:9`: `import { makeAsyncRotatingFileSink, rotationSidecarBase } from "@t3tools/shared/logging";`), not to the Session.
- **Orca:** stores it with the row, cut to 16 KiB (`src/main/native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds.ts:29`: "export const PROVIDER_FRAME_PAYLOAD_LIMITS: JournalPayloadLimits = { inlineHeadBytes: 16 * 1024 }").
- **Class:** Orca only (and Orca caps the size; DM Bench's "nothing is dropped" goes further).
- **What forced it:** nothing recorded.
- **Following the apps would be:** the apps differ; neither keeps every raw message in full with the Session (inferred).

### 15. Ticket 5, point 11: usage (tokens per Turn, how full the context is, account limits) is a Session Item

- **DM Bench:** all three usage figures are items in the Session.
- **T3 Code:** none is an item. Tokens sit on the turn (`packages/contracts/src/orchestrationV2.ts:1568`: "tokenUsage: Schema.optional(OrchestrationV2ProviderTurnTokenUsage),"), context fill on the harness conversation (`:1464`: "contextUsage: Schema.optional(Schema.NullOr(ThreadTokenUsageSnapshot)).pipe("), account limits on the harness (`packages/contracts/src/server.ts:361`: "usageLimits: Schema.optional(ServerProviderUsageLimits),").
- **Orca:** none is an item either. Context fill sits on the turn (`src/shared/agent-session/journal/agent-journal-turn-lifecycle.ts:32`: "contextUsage?: AgentSessionContextUsage"); account limits are read by a separate service (`src/main/rate-limits/`).
- **Class:** neither, solved differently.
- **What forced it:** nothing recorded.
- **Following the apps would be:** usage figures are attached to the turn, the conversation and the account, and are not rows in the Session (inferred).

### 16. Ticket 5, point 11: checkpoints exist where the harness can rewind files

- **DM Bench:** the checkpoint comes from the harness's ability.
- **T3 Code:** takes the snapshots itself with Git, whatever the harness can do: `docs/internals/01_architecture.md:70`: "Checkpoints use hidden Git refs so workspace snapshots never add commits to the user's branch."
- **Orca:** the same, its own Git snapshots: `src/main/native-chat/checkpoints/rewind-checkpoint-service.ts:54`: "async captureTurnBaseline(input: {".
- **Class:** neither, solved differently.
- **What forced it:** nothing recorded at the time. Ticket 18 point 8 later decided DM Bench takes its own snapshots; whether this sentence of point 11 still stands is not said in the record.
- **Following the apps would be:** DM Bench takes its own file snapshots for every harness (inferred).

### 17. Ticket 5, point 11: a checkpoint is a Session Item

- **DM Bench:** a checkpoint (a saved state of the files to go back to) appears in the Session.
- **T3 Code:** the same: `packages/contracts/src/orchestrationV2.ts:2374`: `type: Schema.Literal("checkpoint"),`.
- **Orca:** keeps checkpoints in a store of their own, beside the chat's rows, not as a row: `src/main/native-chat/checkpoints/rewind-checkpoint-service.ts:53`: "/** Wait for any overlapping active file restore, then capture a pre-turn baseline under a 5 s budget. */".
- **Class:** T3 Code only.
- **What forced it:** nothing recorded.
- **Following the apps would be:** the apps differ; both have checkpoints tied to a turn (inferred).

### 18. Ticket 5, point 11: a suggested next message is a Session Item

- **DM Bench:** the suggestion is one of the items, which means it goes into the Session Record.
- **T3 Code:** sends it on a live side channel, offered only while that turn is the latest: `packages/contracts/src/orchestrationV2.ts:4543`: `subscribePromptSuggestion: "orchestration.subscribePromptSuggestion",`; `apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:13145`: "// Arrives after `result`; offer it only while the completed turn is still the latest."
- **Orca:** a passing field beside the rows: `src/shared/agent-session/agent-session-wire.ts:183`: "promptSuggestion?: AgentSessionPromptSuggestion | null".
- **Class:** neither, solved differently.
- **What forced it:** nothing recorded.
- **Following the apps would be:** the suggestion is shown in the message box for the moment and not kept (inferred).

### 19. Ticket 5, point 11: a Session title suggested by the harness is a Session Item

- **DM Bench:** the suggestion is one of the items.
- **T3 Code:** the title is a property of the thread, which T3 Code can also push to the harness: `packages/provider-core/src/server/ProviderAdapter.ts:1048`: "readonly applyThreadTitle?: (input: {".
- **Orca:** the title is a property of the Session's record: `src/main/native-chat/conversation-naming/structured-chat-provider-name.ts:14`: "const stored = record.providerConversationTitle".
- **Class:** neither, solved differently.
- **What forced it:** nothing recorded.
- **Following the apps would be:** a suggested title changes the Session's name and is not an item (inferred).

### 20. Ticket 5, point 11: the todo list is a kind of Session Item

- **DM Bench:** a todo list is its own item.
- **T3 Code:** the same: `packages/contracts/src/orchestrationV2.ts:2303`: `type: Schema.Literal("todo_list"),`.
- **Orca:** shows todo lists, built from tool calls; no item kind of its own: `src/shared/native-chat/input/task-lists/native-chat-task-list.ts:16`: "export type NativeChatTaskListTool = 'todowrite' | 'update_plan'".
- **Class:** T3 Code only.
- **What forced it:** nothing recorded.
- **Following the apps would be:** the apps differ; both draw a todo list on screen (inferred).

### 21. Ticket 5, point 11: a tool call carries a kind (read, edit, run a command, search, web, other), its input and its output

- **DM Bench:** the adapter says what kind of tool it was.
- **T3 Code:** the adapter sorts tools into item types: `apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:4606`: "function classifyClaudeNativeTool(toolName: string): ClaudeToolClassification {"; command, file search, web search and file change are types of their own (`packages/contracts/src/orchestrationV2.ts:2333`: `type: Schema.Literal("command_execution"),`). "Read" has no type; the web app works it out (`apps/web/src/session-logic.ts:492`).
- **Orca:** the record holds the tool's name and input, and the screen works out the kind from the name: `src/shared/agent-session/journal/agent-session-journal-types.ts:110-112`: "kind: 'tool-call'" / "name: string" / "input: unknown"; `src/shared/native-chat/tools/native-chat-tool-icon.ts:132`: "export function nativeChatToolCategory(".
- **Class:** T3 Code only.
- **What forced it:** nothing recorded.
- **Following the apps would be:** the apps differ; both store the tool's input and output and show a kind on screen (inferred).

### 22. Ticket 5, point 10: idle means nothing more is coming

- **DM Bench:** a Session is shown idle only when nothing will happen by itself any more.
- **T3 Code:** a command or monitor left running does not keep a thread busy unless the agent marked it as awaited: `packages/shared/src/orchestrationV2PendingBackgroundWork.ts:107-108`: "// Commands and monitors are as often a dev server or its watchdog as a wait, so they hold" / "// only when the agent marks them awaited."
- **Orca:** such work keeps the row working: `src/shared/agent-status/lifecycle/agent-lead-status-fold.ts:61`: "The lead ended its turn and only background shells (no agent work) keep the row working, with no task wake-up owed: it takes input again."
- **Class:** Orca only.
- **What forced it:** nothing recorded.
- **Following the apps would be:** the apps differ; both keep agent work (subagents) in the busy state after a turn ends (inferred).

### 23. Ticket 5, point 4: a missing harness is reported, with a pointer to the install instructions

- **DM Bench:** says the harness is missing and points to how to install it.
- **T3 Code:** says it is missing (`apps/server/src/provider/ClaudeProvider.ts:886`: "? \"Claude Agent CLI (`claude`) was not found on PATH.\""), and offers to install it in the app (`docs/user/install.md:85`: "If Codex, Claude or Antigravity is missing on an environment, you can install it there as you sign in."). For Pi it gives the command (`packages/provider-pi/src/server/status.ts:485`: "Pi CLI (`pi`) is not installed or not on PATH. Install with `npm install -g ...`").
- **Orca:** says it is missing and offers to install: `src/shared/agent-session/failures/agent-session-failure-copy.ts:104`: "\"{{agent}} isn't installed on the computer running this chat. Install it from the chat in a current version of Orca.\",".
- **Class:** neither, solved differently. Both report it; where they can, they install it instead of only pointing to instructions.
- **What forced it:** an earlier part of the same point (never install a copy); no reason is recorded for that.
- **Following the apps would be:** the message carries an install button, or at least the install command (inferred).

### 24. Ticket 5, point 5: the Claude Code Harness Adapter names the SDK's three setting sources itself

- **DM Bench:** the adapter writes out "user, project, local" instead of relying on the SDK's default.
- **T3 Code:** does not name them for a chat. The only full list found in the adapter is in a read of the settings, not the start of a chat (`apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:6983`: `settingSources: customHome ? ["project", "local"] : ["user", "project", "local"],`).
- **Orca:** names them. `src/main/claude/structured/launch/claude-discovery-options.ts:6`: "export const CLAUDE_DEFAULT_SETTING_SOURCES = ['user', 'project', 'local'] as const".
- **Class:** Orca only.
- **What forced it:** nothing recorded. The point was corrected on 25 December 2026 "with Daniel's agreement", and the correction keeps the sentence without giving a reason.
- **Following the apps would be:** the apps differ in wording and agree in result: all three sources load (inferred).

## 3. Follows both apps

In the order of the record.

### ADR 0002 and ticket 17: DM Bench never modifies a harness program

- **Class:** both (an absence: no patch of a harness program was found in either clone).
- **T3 Code:** `apps/server/src/provider/ClaudeAuth.ts:22`: "Sign-in runs the unmodified `claude auth login`". Its `patches/` folder patches code libraries only.
- **Orca:** starts the program it finds, `src/main/claude/structured/launch/claude-structured-launch-resolution.ts:274`: "pathToClaudeCodeExecutable: command,". Its `config/patches/` holds library patches only.

### ADR 0002 and ticket 17: DM Bench never removes one of a harness's sign-in methods

- **Class:** both (judgement call, see part 6).
- **T3 Code:** offers three of Claude's methods, `apps/server/src/provider/ClaudeAuth.ts:26`: "const CLAUDE_AUTH_METHODS: ReadonlyArray<ProviderAuthMethod> = [" (subscription, Console, single sign-on).
- **Orca:** leaves the harness's own methods in place; its account screen uses one, `src/main/claude-accounts/sign-in/claude-login-session.ts:72`: "['auth', 'login', '--claudeai']".

### ADR 0002, "Considered Options": the user's subscription is used, not "API keys only"

- **Class:** both (both use a subscription sign-in and also accept API keys).
- **T3 Code:** `apps/server/src/provider/ClaudeAuth.ts:30`: `description: "Use a Claude Pro, Max, Team, or Enterprise plan.",` and `:36`: `description: "Use API usage billing from an Anthropic Console account.",`.
- **Orca:** `docs/site/content/docs/agents/native-chat.mdx:36` (design note): "you can use a Google account, a **Gemini API key** [...] or **Google Agent Platform**".

### Ticket 17, point 2: the scope is Daniel's own use and an open-source app people run on their own machines

- **Class:** both (both are open source and run harnesses on the user's own machine; see the correction in part 5 about what they offer beyond that).
- **T3 Code:** `LICENSE:1`: "MIT License"; `docs/internals/01_architecture.md:3`: "T3 Code keeps execution in the environment that owns the workspace."
- **Orca:** `LICENSE:1`: "MIT License"; `docs/site/content/docs/managed-configuration.mdx:6`: "By default, Orca is local-first and sign-in is optional."

### ADR 0003 and ticket 5 "The contract between DM Bench and a harness", point 1: DM Bench has its own Harness Contract; the open standard ACP (Agent Client Protocol) is not the contract

- **Class:** both.
- **T3 Code:** `docs/internals/03_providers.md:3-4`: "Provider protocols, account ownership, permissions, and capabilities belong at the" / "[adapter boundary](../../packages/provider-core/src/server/ProviderAdapter.ts)."
- **Orca:** its own shared record items, `src/shared/agent-session/journal/agent-session-journal-types.ts:229`: "kind: 'approval'" (one of several), filled by its adapters (`src/main/native-chat/agent-session-wire/providers/structured-agent-session-adapter.ts:202`: "dispatch(input: StructuredAgentSessionDispatchInput): Promise<AgentSessionDispatchOutcome>").

### ADR 0003 and ticket 5, point 1: each Harness Adapter speaks its harness's own protocol (Agent SDK, `agy acp`, Pi's RPC mode, Codex's app server)

- **Class:** both, for all four harnesses.
- **T3 Code:** `apps/server/package.json:37`: `"@anthropic-ai/claude-agent-sdk": "0.3.326",`; `apps/server/src/provider/codexLaunchArgs.ts:27`: `return ["app-server", ...`; `packages/provider-pi/src/server/mcpInjection.ts:281`: `"rpc",`; `apps/server/src/provider/antigravityAuthSupport.ts:801`: `"acp",`.
- **Orca:** `src/main/claude/claude-agent-sdk-loader.ts:5`: "() => import('@anthropic-ai/claude-agent-sdk')"; `src/main/codex/structured/launch/codex-structured-launch-resolution.ts:291`: "args: [...prefixArgs, ...codexOrcaHooksOffArgs(codexHome), ...args, 'app-server'],"; `src/main/pi/rpc/launch/rpc-launch.ts:196`: "'--mode',"; `src/main/antigravity/antigravity-acp-launch-spec.ts:1`: "Every Antigravity chat runs `agy acp`".

### ADR 0003 and ticket 5, point 2: the part of the Antigravity adapter that speaks ACP is kept separate from the Antigravity-specific part

- **Class:** both.
- **T3 Code:** `apps/server/src/orchestration-v2/Adapters/AntigravityAdapter.ts:74`: "makeAcpAdapter," imported from the shared package `@t3tools/provider-acp/server/adapter` (`:77`).
- **Orca:** `src/main/antigravity/antigravity-acp-launch-spec.ts:5`: "import type { AcpLaunchSpec } from '../acp/launch/acp-launch-contract'", one launch description among many for the shared ACP code (`src/main/acp/launch/acp-launch-registry.ts:216`: "ANTIGRAVITY_LAUNCH_SPEC,").

### Ticket 5, point 3: Claude Code is driven through Anthropic's Agent SDK for TypeScript, pointed at the installed `claude`

- **Class:** both.
- **T3 Code:** `apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:3082`: "? { pathToClaudeCodeExecutable: input.settings.binaryPath }"; the default program name is `claude` (`packages/contracts/src/settings.ts:910`: `binaryPath: makeBinaryPathSetting("claude").pipe(`).
- **Orca:** `src/main/claude/structured/launch/claude-structured-launch-resolution.ts:274`: "pathToClaudeCodeExecutable: command," (the user's `claude`, or a copy Orca downloaded; that difference is point 4).

### Ticket 5, point 3: the part of DM Bench that runs Harness Adapters runs on Node

- **Class:** both.
- **T3 Code:** `apps/server/package.json:118`: `"node": "^22.16 || ^23.11 || >=24.10"`.
- **Orca:** `docs/ARCHITECTURE.md:54` (design note): "Electron main [...] By default it also hosts the runtime." (Electron's main process is a Node program); `:58`: "`orcad` | The same runtime without Electron."

### Ticket 5, point 4: each adapter states the oldest version it supports and tells the user when theirs is older

- **Class:** both.
- **T3 Code:** `apps/server/src/provider/ClaudeModelCatalog.ts:412`: "return `Claude Code ${versionLabel} is too old for ${unavailable.model.name}. Upgrade to v${minVersion} or newer to access it.`;"; version ranges per harness in `apps/server/src/provider/model-manifest.json:30`: `{ "range": ">=2.1.280", "status": "supported" },`.
- **Orca:** `src/main/pi/rpc/launch/rpc-launch-resolution.ts:82`: "export const PI_RPC_MINIMUM_VERSIONS = ['0.84.0'] as const"; `src/main/acp/launch/acp-minimum-versions.ts:4`: "export const OPENCODE_MINIMUM_VERSIONS = ['1.18.31', '2.0.14'] as const".

### Ticket 5, point 5: the user's own setup (settings, skills, hooks, MCP servers, CLAUDE.md) loads as in the terminal

- **Class:** both (Claude Code, which is what the point is about).
- **T3 Code:** keeps Claude Code's own instructions, `apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:3086-3088`: `systemPrompt: {` / `type: "preset" as const,` / `preset: "claude_code" as const,`, and passes no list of setting sources when it starts a chat, so the SDK loads all of them (`/Users/danielmulec/Projekte/dm-bench-scratch/session-view-capture/node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts:4158-4159`, the Agent SDK 0.3.358: "When omitted, all sources are" / "loaded (matches CLI defaults)."; that T3 Code passes none is read, not run).
- **Orca:** `src/main/claude/structured/launch/claude-structured-launch-resolution.ts:71`: "settingSources: [...CLAUDE_DEFAULT_SETTING_SOURCES],".

### Ticket 5, point 6: a Harness Adapter declares Capabilities, and the interface draws from them

- **Class:** both.
- **T3 Code:** `packages/contracts/src/orchestrationV2.ts:505`: "export const OrchestrationV2ProviderCapabilities = Schema.Struct({".
- **Orca:** `src/shared/agent-session/capabilities/agent-session-capabilities.ts:4`: "rewind: boolean" (one of the declared abilities).

### Ticket 5, point 6: the Slash Commands listed are only those that work when a program drives the harness

- **Class:** both (both list what the harness reports to a program and add some commands of their own).
- **T3 Code:** `apps/server/src/provider/ClaudeProvider.ts:739`: "slashCommands: parseClaudeInitializationCommands(init.commands),".
- **Orca:** `src/main/claude/command-catalog/claude-slash-command-catalog.ts:3`: "// Stream init carries name arrays; control initialization and reloads carry descriptors." (the catalog is built from what the running program reports).

### Ticket 5, point 7: a feature gets its own Session Item only when a switch, list or plain row is not enough

- **Class:** both (in substance: each has a short set of special items and a general one for the rest).
- **T3 Code:** `packages/contracts/src/orchestrationV2.ts:2493`: `type: Schema.Literal("dynamic_tool"),` is the general item for any other tool.
- **Orca:** `src/shared/agent-session/journal/agent-session-journal-types.ts:110`: "kind: 'tool-call'", one general item for every tool.

### Ticket 5, point 7: such an item is named by what it is, never by the harness

- **Class:** both (no item type named after a harness was found in either list).
- **T3 Code:** `packages/contracts/src/orchestrationV2.ts:2303`: `type: Schema.Literal("todo_list"),`.
- **Orca:** `src/shared/agent-session/journal/agent-session-journal-types.ts:125`: "kind: 'diff'".

### Ticket 5, point 8: a control is hidden when the harness lacks the feature

- **Class:** both.
- **T3 Code:** `apps/web/src/components/chat/runtimeModeConfig.ts:54`: "? runtimeModeOptions.filter((mode) => supportedRuntimeModes.includes(mode))".
- **Orca:** `src/shared/agent-launch/permissions/agent-chat-permission-support.ts:84`: "pi: null," (no permission picker for Pi).

### Ticket 5, point 8: a control is greyed out with a reason when the feature exists but cannot be used right now

- **Class:** both.
- **T3 Code:** `apps/web/src/components/chat/ChatComposer.tsx:1356-1357`: "// Modes above an administrator's ceiling, or that the provider cannot run in this folder," / "// stay listed, disabled with the reason."
- **Orca:** `src/renderer/src/components/native-chat/session/options/controls/native-chat-session-option-labels-text.ts:50`: "'Available after the session starts.'".

### Ticket 5, point 8: no notice for a left-out terminal feature, and left-out commands are not listed

- **Class:** both (read: the lists come from what the harness reports; no notice about omitted terminal features was found. The record says both were also observed running on 24 December 2026; not repeated here).
- **T3 Code:** `apps/web/src/components/chat/ComposerCommandMenu.tsx:294`: "gt`No matching command.`))}".
- **Orca:** `src/main/claude/command-catalog/claude-slash-command-catalog.ts:3` (the list is what the program reports). When `/clear`, `/reset` or `/new` is typed anyway, Orca refuses with a message (`src/main/claude/structured/dispatch/claude-structured-dispatch-content.ts:219`: "'Claude chat reset commands are not available as message prompts',"), a case the point leaves out on purpose.

### Ticket 5, point 10: the contract promises no prompt-and-answer pairs

- **Class:** both (a harness can start working without a new message from the user).
- **T3 Code:** `docs/internals/03_providers.md:106-108`: "**Work outliving a turn.** Background tasks, subagents, and provider-initiated continuations can" / "report after T3's turn settles. Route subagent updates by subagent (not active run), request" / "continuations when needed".
- **Orca:** `src/shared/agent-session/journal/agent-journal-turn-lifecycle.ts:19-21`: "Journal key of the user item that opened the turn. A lifecycle row may key" / "itself when provider output opened a turn with no user item".

### Ticket 5, point 10: a Turn start reports why it started (the user's message, or background work that finished)

- **Class:** both. The record says otherwise; see part 5.
- **T3 Code:** marks a turn the harness started by who made its message: `apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:5726`: `return input.message.createdBy === "agent" && input.message.creationSource === "provider";`.
- **Orca:** `src/shared/agent-session/journal/agent-journal-turn-lifecycle.ts:36-37`: "Root turn whose background task notification opened this turn; chained notifications keep the root." / "originTurnItemId?: string".

### Ticket 5, point 10: a Turn end reports how (done, interrupted, failed, stopped by a usage limit)

- **Class:** both.
- **T3 Code:** `packages/contracts/src/orchestrationV2.ts:854-856`: `"completed",` / `"interrupted",` / `"failed",`; `:2008`: `"usage_limit",`.
- **Orca:** `src/shared/agent-status/lifecycle/agent-turn-outcome.ts:4-9`: "export const AGENT_JOURNAL_TURN_OUTCOMES = [" 'success', 'failure', 'cancellation', 'superseded'; `src/shared/agent-session/failures/agent-session-failure.ts:112`: "'usageLimitReached',".

### Ticket 5, point 10: the Session's state is working (background work included), waiting for the user, or idle

- **Class:** both (each has more states than three, and both count background work, T3 Code only some of it; next entry).
- **T3 Code:** `packages/client-runtime/src/state/threadStatus.ts:13`: `| "working"` in a list that also has "approval", "input", "waiting", "ready".
- **Orca:** `src/shared/agent-status/contracts/agent-status-types.ts:32`: "export const AGENT_STATUS_STATES = ['working', 'blocked', 'waiting', 'done'] as const".

### Ticket 5, point 11: Session Items open, update while they stream, and close

- **Class:** both.
- **T3 Code:** `packages/contracts/src/orchestrationV2.ts:2284`: "streaming: Schema.Boolean," (on the assistant's message).
- **Orca:** `src/main/native-chat/agent-session-timeline/provider-timeline-event.ts:80`, `:85`, `:94`: "type: 'item.open'", "type: 'item.update'", "type: 'item.close'".

### Ticket 5, point 11: the user's message is a Session Item

- **Class:** both.
- **T3 Code:** `packages/contracts/src/orchestrationV2.ts:2257`: `type: Schema.Literal("user_message"),`.
- **Orca:** `src/shared/native-chat/native-chat-types.ts:58`: "export const NATIVE_CHAT_ROLES = ['user', 'assistant', 'tool', 'reasoning', 'system'] as const".

### Ticket 5, point 11: assistant text

- **Class:** both.
- **T3 Code:** `packages/contracts/src/orchestrationV2.ts:2275`: `type: Schema.Literal("assistant_message"),`.
- **Orca:** `src/main/native-chat/agent-session-timeline/provider-timeline-event.ts:27`: "export type ProviderTimelineTextChannel = 'assistant' | 'reasoning'".

### Ticket 5, point 11: thinking

- **Class:** both.
- **T3 Code:** `packages/contracts/src/orchestrationV2.ts:2288`: `type: Schema.Literal("reasoning"),`.
- **Orca:** `src/main/native-chat/agent-session-timeline/provider-timeline-event.ts:27`: "'assistant' | 'reasoning'".

### Ticket 5, point 11: a file change is shown as a diff per file

- **Class:** both.
- **T3 Code:** `packages/contracts/src/orchestrationV2.ts:2320-2324`: `type: Schema.Literal("file_change"),` / "fileName: TrimmedNonEmptyString," [...] "diffStr: Schema.optional(Schema.String),".
- **Orca:** `src/shared/agent-session/journal/agent-session-journal-types.ts:125-129`: "kind: 'diff'" / "path: string" [...] "patch: AgentJournalBoundedPayload" (one row can cover several files: "2 files").

### Ticket 5, point 11: a Harness Request is a Session Item

- **Class:** both.
- **T3 Code:** `packages/contracts/src/orchestrationV2.ts:2362`: `type: Schema.Literal("approval_request"),` (and `:2310` `"user_input_request"`).
- **Orca:** `src/shared/agent-session/journal/agent-session-journal-types.ts:229`: "kind: 'approval'" (and `:248` "kind: 'question'").

### Ticket 5, point 11: a proposed plan is shown

- **Class:** both.
- **T3 Code:** `packages/contracts/src/orchestrationV2.ts:2296`: `type: Schema.Literal("proposed_plan"),`.
- **Orca:** `src/main/codex/structured/items/codex-structured-item-translation.ts:306`: "presentation: 'plan-document'"; for Claude the plan sits in the approval (`src/shared/agent-session/journal/agent-session-journal-approval-subject.ts:8-9`: "export type AgentJournalPlanApprovalSubject = {" / "kind: 'plan'").

### Ticket 5, point 11: a subagent or background task has its own Session Items nested inside

- **Class:** both.
- **T3 Code:** `packages/contracts/src/orchestrationV2.ts:2477` and `:2482`: `type: Schema.Literal("subagent"),` with `childThreadId: Schema.NullOr(ThreadId),` (the subagent's own items).
- **Orca:** `src/shared/agent-session/journal/agent-session-journal-types.ts:330-332`: "export type AgentJournalProducerLinkage = {" [...] "agentId?: string" (each row says which subagent made it).

### Ticket 5, point 11: an image can be in any message

- **Class:** both.
- **T3 Code:** `packages/contracts/src/orchestrationV2.ts:1790`: "attachments: Schema.Array(ChatAttachment)," (on every conversation message).
- **Orca:** `src/shared/agent-session/journal/agent-session-journal-schemas.ts:64`: "type: z.literal('image-ref')," (a block any message can carry).

### Ticket 5, point 11: notices (an error, a retry, a compaction, hook output) are Session Items

- **Class:** both.
- **T3 Code:** `packages/contracts/src/orchestrationV2.ts:2398`, `:2405`, `:2411`: `type: Schema.Literal("system_notice"),`, `"error"`, `"compaction"`.
- **Orca:** `src/shared/agent-session/journal/agent-session-journal-types.ts:294-296`: "export type AgentJournalPlainStatusItem = AgentJournalStatusItemFields & {" / "text: string" (status rows carry these notices).

### Ticket 5, point 12: the harness waits until the request is answered

- **Class:** both (T3 Code's plan handling above is the exception).
- **T3 Code:** `packages/provider-core/src/server/ProviderAdapter.ts:1098`: "readonly respondToRuntimeRequest: (", answering a request whose status is `"pending"` (`packages/contracts/src/orchestrationV2.ts:1622`).
- **Orca:** `src/shared/agent-session/journal/agent-session-journal-types.ts:135`: "/** Durable resolution uses compare-and-set so competing clients cannot invoke the provider callback twice. */".

### Ticket 5, point 12: the request carries the answers the harness offers, and the interface shows exactly those

- **Class:** both (two differences: T3 Code maps the answers onto five fixed decision words, and shows four buttons of its own when a harness sends none, `apps/web/src/components/chat/ComposerPendingApprovalActions.tsx:61-62`: "providerOptions ??" / "DEFAULT_APPROVAL_OPTIONS.map(...)").
- **T3 Code:** `packages/contracts/src/orchestrationV2.ts:2370`: "options: Schema.optional(Schema.Array(ProviderApprovalOption))," and `docs/internals/03_providers.md:49`: "Pass native approval and question option IDs through unchanged".
- **Orca:** `src/shared/agent-session/journal/agent-session-journal-schemas.ts:101`: "const PromptOption = z.object({".

### Ticket 5, point 12: a subagent's request arrives the same way, marked with the subagent

- **Class:** both.
- **T3 Code:** `docs/user/permission-modes.md:14`: "Subagent approval requests appear in the parent conversation with the subagent's name".
- **Orca:** `src/shared/agent-session/journal/agent-session-journal-types.ts:332`: "agentId?: string" (on every row, requests included).

### Ticket 5, point 13: every harness must take start, resume, send, interrupt, answer a request, change an option and close

- **Class:** both.
- **T3 Code:** `packages/provider-core/src/server/ProviderAdapter.ts:956`, `:989`, `:1080`, `:1098`: "readonly resumeThread: (input: {", "readonly startTurn: (", "readonly interruptTurn: (", "readonly respondToRuntimeRequest: (".
- **Orca:** `src/main/native-chat/agent-session-wire/providers/structured-agent-session-adapter.ts:197`, `:202`, `:300`, `:311`: "acquire(input: ...)", "dispatch(input: ...)", "answerPrompt(input: {", "setOption("; `structured-agent-session-adapter-stop.ts:59`: "cancelTurn(input: {".

### Ticket 5, point 13: starting takes a list of MCP servers (extra tool programs) DM Bench supplies

- **Class:** both.
- **T3 Code:** `apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:3085`: "...(input.mcpServers === undefined ? {} : { mcpServers: input.mcpServers }),".
- **Orca:** `src/main/acp/launch/acp-structured-launch-mcp.ts:33`: "toolServers: StructuredAgentLaunchBasis['toolServers']".

### Ticket 5, point 14: fork, rewind and compact are optional, declared as Capabilities

- **Class:** both.
- **T3 Code:** `packages/provider-core/src/server/ProviderAdapter.ts:995`: "readonly compactThread?: (" ; fork and rollback are switched off by capability (`docs/internals/03_providers.md:44`: "Turn off fork, rollback, steering, or").
- **Orca:** `src/shared/agent-session/capabilities/agent-session-capabilities.ts:4`, `:9`, `:13`: "rewind: boolean", "fork?: 'checkpoint' | 'tip' | 'portable'", "compact: boolean".

### Ticket 5, point 14: stopping a single subagent or background task is optional

- **Class:** both.
- **T3 Code:** `packages/provider-core/src/server/ProviderAdapter.ts:1052` and `:1083`: "readonly stopTask?: (input: {", "readonly stopSubagent?: (input: {".
- **Orca:** `src/main/native-chat/agent-session-wire/providers/structured-agent-session-adapter-stop.ts:50`: "stopBackgroundTasks?(input: {" with `:53`: "taskIds: readonly string[]".

### Ticket 5, point 14: asking for usage on demand is optional

- **Class:** both.
- **T3 Code:** `packages/provider-core/src/server/driver.ts:154`: "readonly usage?: ProviderUsageReader<Config, UsageR>;".
- **Orca:** `src/main/native-chat/agent-session-wire/providers/structured-agent-session-adapter.ts:177`: "readAccountUsage?(record: AgentSessionRecord, signal: AbortSignal): Promise<CodexAccountUsageRead>".

## 4. No decision to compare

- Ticket 17, point 3 (no vendor is asked for approval now): a step of the project toward the vendors, not a behaviour of DM Bench; code cannot show whether either team asked.
- Ticket 17, "Risk accepted knowingly": records a risk Daniel accepts; the fallback to an API key follows from ADR 0002, compared above.
- ADR 0003 and ticket 5, point 2, second half (nothing is built for a second ACP harness before one is added): the order in which code gets written; the clones show only where the apps ended up (both already run many ACP harnesses). Judgement call, see part 6.
- Ticket 5, "Left for later" (the install guide screen, the rebuilt features and what a harness may change, the typed left-out command): hands work to other tickets.
- Ticket 5, "Facts checked for this decision": facts, not decisions; where the code contradicts or completes them is in part 5.

## 5. Corrections

1. **ADR 0002:** "This is what lets people use the subscriptions they already have, and it is the footing T3 Code and Orca stand on." **Ticket 17, point 2:** "This is the footing T3 Code and Orca stand on." Both apps do run the vendors' harness programs on the user's subscription. They do not keep to "never handles sign-in or credentials": both offer sign-in buttons and read or store tokens. `apps/server/src/provider/claudeResetCredits.ts:201` (T3 Code, not on macOS): "const credentials = yield* readJson(Credentials, path.join(configDir, \".credentials.json\"));". `docs/site/content/docs/agents/usage-tracking.mdx:39` (Orca): "When polling is enabled, Orca uses the token from your existing Claude Code login." Full evidence in departures 1 and 2.
2. **Ticket 17, "Risk accepted knowingly":** "T3 Code and Orca both build on that SDK, which shows the approach is common, not that it is approved." True, and incomplete: both also start Claude's claude.ai sign-in from their own screens (`apps/server/src/provider/ClaudeAuth.ts:246`; `src/main/claude-accounts/sign-in/claude-login-session.ts:72`), which DM Bench does not.
3. **Ticket 5, "Facts checked":** "Why a Turn started was not found as a field in either; it is ours." Contradicted. Orca, `src/shared/agent-session/journal/agent-journal-turn-lifecycle.ts:36-37`: "Root turn whose background task notification opened this turn; chained notifications keep the root." / "originTurnItemId?: string" (and `:22` "userItemId?: string"). T3 Code, `apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:5726`: `input.message.createdBy === "agent" && input.message.creationSource === "provider"`.
4. **Ticket 5, "Facts checked":** "T3 Code and Orca both load the user, project and local setting sources for Claude Code (`orca/src/main/bots/bot-tools-claude-check.ts:51`)." The conclusion holds, but that line is a check of a tool that runs with hooks switched off (`:52`: "settings: { disableAllHooks: true },"), not the start of a chat. The chat start is `src/main/claude/structured/launch/claude-structured-launch-resolution.ts:71`: "settingSources: [...CLAUDE_DEFAULT_SETTING_SOURCES],".
5. **Ticket 5, "Facts checked":** "T3 Code's adapter requires start, resume, start turn, steer, interrupt, answer, read snapshot, rollback and fork". Incomplete: the Claude adapter fails the required read, `apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:19055`: "Claude V2 adapter does not implement snapshots."
6. **Ticket 5, "Facts checked":** "Both use ACP only where a harness speaks it [...] T3 Code's rule: native adapters \"are only for non-ACP protocols\"". Incomplete: it does not follow that T3 Code uses ACP wherever a harness offers it. It drives OpenCode through `opencode serve` (`packages/provider-opencode/src/server/OpenCodeRuntime.ts:650`) and Cursor through `@cursor/sdk` (`packages/provider-cursor/package.json:19`), while Orca drives both through `acp`.
7. **Ticket 5, "Facts checked" (on point 8):** "both draw these controls from what each adapter declares." Incomplete: both also check harness names in interface code (departure 7).

Confirmed by this pass: "T3 Code and Orca route these four harnesses the same way" (ADR 0003 and point 1), and the 25 December correction that T3 Code passes no `settingSources` when it starts a chat.

## 6. Not read, not found, unsure

**Not read**
- Nothing was run. The screen captures and reports of the 24 December runs, the research branches and the vendor pages other than the Anthropic legal page were not opened.
- The large adapter files were searched and read in parts only, T3 Code's Claude adapter (about 19,000 lines) above all. T3 Code's Pi adapter and Orca's Pi translator were not read for unknown messages (departures 13 and 14).
- The phone apps were not checked separately.
- Where a harness cannot be driven the same way (accounts in WSL or over SSH), nothing was traced.

**Absence claims that rest on text searches, not on reading everything**
- Neither app patches a harness program.
- No item type is named after a harness.
- T3 Code has no catch-all row for an unknown message (inferred from the handlers, departure 13).
- Neither app writes down a rule about moving a harness to ACP.
- Neither app shows a notice about left-out terminal features.
- T3 Code's web and phone apps do not show whether a permission mode is enforced by the harness or by T3 Code.

**Judgement calls, and what would settle each**
- Departure 1 (sign-in): if "the user signs in inside the harness itself" were meant to allow a DM Bench button that starts the harness's own login, part of it would be "both". The ADR's rejected option "DM Bench offers the vendor's sign-in itself" reads the other way.
- Sign-in methods "both" (A2-4): Orca removes API-key variables from the environment of some helper runs (`src/main/claude/child-process/claude-child-process-environment.ts:50`: "stripAuthEnv: true,"), and T3 Code's design note says to "Strip ambient credentials the instance did not configure" (`docs/internals/03_providers.md:12-13`). Neither removes a method from the harness itself.
- Departure 7 (harness names): "both" if only the written aim counts; "neither" for the code as built.
- Departure 6 (permission never shown as enforced): depends on whether a mode the app itself carries out by answering requests counts as "not enforced by the harness".
- Departure 12 (move to ACP): "Orca only" from what Orca does, not from a stated rule. It could be read as "no app has the rule".
- ACP, "nothing built for a second ACP harness" filed under "no decision": it could be "neither, not in the apps".
- Departure 23 (missing harness): the "say so" half is what both do; only "point to instructions instead of installing" departs, and that follows from departure 3.
- Departure 21 (tool kinds): T3 Code's web app also derives "read" itself, so T3 Code follows DM Bench only for the other kinds.
- State "working, waiting, idle" filed under "both": both have more states than three.
- Orca's user setup under a managed (added) account uses other folders; whether the user's own setup loads there exactly as in the terminal was not traced.

**Later tickets that touch these points** (other areas, not compared here): ticket 18 point 7 (DM Bench's own permission modes, and never answering a request) and point 8 (its own file snapshots and rewind); ticket 25 (reading history back).

## Progress

Order of the record. "A2" means ADR 0002, "T5.3" means ticket 5 point 3, "T17" ticket 17.

- A2-1 / T17.1 Runs the unmodified harness, user signs in inside the harness, DM Bench never handles sign-in: done (neither, solved differently)
- A2-2 / T5 carried over / T17 A Harness Adapter never reads, stores or forwards a credential: done (neither, solved differently)
- A2-3 / T17 DM Bench never modifies a harness binary: done (both)
- A2-4 / T17 DM Bench never removes one of a harness's sign-in methods: done (both)
- A2-5 Subscription use is the route, not "API keys only": done (both)
- T17.2 Scope: own use and open-source self-run app: done (both)
- T17.3 No vendor asked for approval now: done (no decision to compare)
- T17 "Risk accepted knowingly": done (no decision to compare)
- A3 / T5.1a Own Harness Contract, not ACP: done (both)
- A3 / T5.1b Each adapter speaks its vendor's own protocol (four routes): done (both)
- A3 / T5.1c A harness moves to ACP when its vendor supports ACP natively: done (Orca only)
- A3 / T5.2a ACP part of the Antigravity adapter kept separate: done (both)
- A3 / T5.2b Nothing built for a second ACP harness before one is added: done (no decision to compare)
- T5.3a Claude Code through the Agent SDK for TypeScript, pointed at the installed claude: done (both)
- T5.3b The part that runs Harness Adapters runs on Node: done (both)
- T5.4a Always the installed harness, never a copy DM Bench ships or installs: done (neither, solved differently)
- T5.4b Each adapter states an oldest supported version and tells the user: done (both)
- T5.4c A missing harness: say so and point to install instructions: done (neither, solved differently)
- T5.5a The user's own setup loads as in the terminal: done (both)
- T5.5b The adapter names the SDK's three setting sources itself: done (Orca only)
- A3 / T5.6a No code outside an adapter checks which harness is running: done (neither, solved differently)
- T5.6b Capabilities declared, interface draws from them: done (both)
- T5.6c Harness Options declared (name, kind, values, current), including model, thinking, permission mode: done (Orca only)
- T5.6d Slash Commands: only those that work when a program drives the harness: done (both)
- T5.7a A feature gets its own Session Item only when a switch, list or plain row is not enough: done (both)
- T5.7b Such an item is named by what it is, never by the harness: done (both)
- A3 / T5.8a A missing feature is not rebuilt: done (neither, solved differently)
- T5.8b Control hidden when the harness lacks the feature: done (both)
- T5.8c Greyed out with a reason when it cannot be used right now: done (both)
- T5.8d No notice for a left-out terminal feature; left-out commands not listed: done (both)
- A3 / T5.8e A permission setting the harness does not enforce is never shown as if it did: done (neither, solved differently)
- T5.9a Output not understood is shown as a plain collapsed row: done (Orca only)
- T5.9b The raw message is stored beside it, nothing dropped: done (Orca only)
- T5.10a The contract promises no prompt-and-answer pairs: done (both)
- T5.10b A Turn start reports why it started: done (both)
- T5.10c A Turn end reports how (done, interrupted, failed, usage limit): done (both)
- T5.10d Session state: working (background included), waiting for user, idle: done (both)
- T5.10d2 Idle means nothing more is coming: done (Orca only)
- T5.10e A message sent while the harness works is delivered immediately: done (T3 Code only)
- T5.11a Session Items open, update while streaming, close: done (both)
- T5.11b Kind: user's message: done (both)
- T5.11c Kind: assistant text: done (both)
- T5.11d Kind: thinking: done (both)
- T5.11e Kind: tool call with a kind, input, output: done (T3 Code only)
- T5.11f Kind: file change as a diff per file: done (both)
- T5.11g Kind: Harness Request as a Session Item: done (both)
- T5.11h Kind: todo list: done (T3 Code only)
- T5.11i Kind: proposed plan: done (both)
- T5.11j Kind: subagent or background task with nested items: done (both)
- T5.11k Kind: image in any message: done (both)
- T5.11l Kind: checkpoint: done (T3 Code only)
- T5.11l2 Checkpoints exist where the harness can rewind files: done (neither, solved differently)
- T5.11m Kind: usage (tokens per Turn, context fullness, account limits): done (neither, solved differently)
- T5.11n Kind: Session title suggested by the harness: done (neither, solved differently)
- T5.11o Kind: suggested next message: done (neither, solved differently)
- T5.11p Kind: notice (error, retry, compaction, hook output): done (both)
- T5.11q Kind: unknown row: done (Orca only, written with T5.9a)
- T5.12a Permission, question and plan approval share one channel: done (Orca only)
- T5.12b The harness waits until the request is answered: done (both)
- T5.12c The request carries the answers the harness offers; the interface shows exactly those: done (both)
- T5.12d A subagent's request arrives the same way, marked: done (both)
- T5.12e DM Bench never answers a request by itself: done (neither, solved differently)
- T5.13a Required commands (start, resume, send, interrupt, answer, change option, close): done (both)
- T5.13b Reading the history back is required of every harness: done (neither, solved differently)
- T5.13c Starting takes a list of MCP servers DM Bench supplies: done (both)
- T5.14a Optional capabilities: fork, rewind, compact: done (both)
- T5.14b Optional: stop a single subagent or background task: done (both)
- T5.14c Optional: ask for usage on demand: done (both)
- T5 "Left for later" and "Facts checked": done (no decision to compare)
