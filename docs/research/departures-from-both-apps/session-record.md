# The Session Record and the session view: which decisions follow T3 Code, Orca, both or neither

Area: ADR 0004, ADR 0013, ticket "Who owns the session record" (issue 6, points 1 to 12), ticket "What the session view looks like" (issue 10, points 1 to 8). Paths are relative to `references/t3code` or `references/orca`. Nothing was run: everything about the apps was read in their code or design notes.

## 1. Count

53 entries. 22 are departures, 26 follow both apps, 5 hold no decision to compare.

- both: 26
- Orca only: 11
- T3 Code only: 9
- neither, solved differently: 2
- neither, not in the apps: 0
- mix: 0 as a single entry. Point 5's changed-files card (from Orca) with its diffs in a side panel (from T3 Code), departures 8 and 9, is a mix when read together.
- no decision to compare: 5

Clones read: T3 Code at `fa1b6d7f`, Orca at `bcf5e20a`, both of 24 December 2026. Words used: a Session is one conversation; the Harness is the coding agent program, such as Claude Code; the Session Record is DM Bench's own saved copy of the conversation and the Harness Conversation is the harness's own memory of it; a Turn is one stretch of work by the Harness; a rewind goes back to an earlier message and drops what came after; a Handoff is a written account of the Session given to a fresh harness conversation; the Host is the computer program that keeps the records and a Remote is a phone or other device connected to it. T3 Code calls a Session a "thread"; Orca calls it a "chat". "Departure N" below means entry N of part 2.

## 2. The departures

Ordered by how much of DM Bench would be built differently if the decision changed to what the apps do, largest first. The order is my estimate (inferred). Where the apps differ, "changed to the apps" means to the other app's way.

### 1. ADR 0004 and "Who owns the session record", point 11: catching up adds missing items and completes unfinished ones, matched by the Harness's own id, which every Session Item keeps

- **DM Bench:** the Harness's id is what says "this is the same item".
- **T3 Code:** takes the app's own ids as primary and the harness's as references, which can be empty: `docs/internals/03_providers.md:9`: "App IDs are primary; provider IDs are refs."; `packages/contracts/src/orchestrationV2.ts:2100`: "nativeItemRef: Schema.NullOr(OrchestrationV2ProviderRef),". Its import refresh compares role and text, not ids (`apps/server/src/project/AgentSessionImporter.ts:317`: "stored[index]?.role === message.role && stored[index]?.text === message.text").
- **Orca:** matches catch-up rows against saved rows by a key built from the harness's ids: `src/main/claude/transcripts/claude-transcript-import-batches.ts:67`: "const existing = saved(agentJournalItemKey(row.identity))". It notes that this is not identity for every harness: `src/shared/agent-session/journal/agent-session-journal-identity.ts:31`: "Codex renumbers items on resume, so persisted item IDs are not identity; Claude preserves UUIDs on fork".
- **Class:** Orca only, with that limit for Codex.
- **What forced it:** nothing recorded. The open ticket "What identifies a Session Item and what catching up may change" (issue 25) reopens this.
- **Following the apps would be:** the apps differ; neither can rely on the harness's id as the identity for every harness (inferred).

### 2. ADR 0004 and "Who owns the session record", point 11: DM Bench catches up by reading the history back when the Harness Conversation holds more than the record (terminal use while idle, a stop mid-Turn, an import)

- **DM Bench:** it reads the history through the Harness Adapter and fills the gap.
- **T3 Code:** reads a harness's history into a thread only for imported sessions. After its own turns, terminal use or a crash I found nothing that reads it back; on restart it closes the rows that were still streaming (`apps/server/src/orchestration-v2/ProviderRuntimeRecoveryService.ts:827-837`). The import does refresh an imported thread that has not run yet (`apps/server/src/project/AgentSessionImporter.ts:302-303`: "// A transcript can change after the import. A thread without runs holds only // imported history, so it takes the changed messages").
- **Orca:** catches up. `src/main/native-chat/agent-session-wire/providers/structured-agent-session-adapter.ts:349`: "catchUpGoneRun?(input: StructuredAgentSessionGoneRun): Promise<'incomplete' | void>", and `structured-agent-session-adapter-account.ts:18`: "reconcileAtRestHistory?(input: StructuredAgentSessionGoneRun): Promise<void>"; the Claude version turns the transcript into saved rows (`src/main/claude/transcripts/claude-transcript-import-batches.ts:13`).
- **Class:** Orca only. T3 Code has this only around import.
- **What forced it:** nothing recorded beyond the session's proposal. The point names the three cases and gives no words of Daniel.
- **Following the apps would be:** both read a harness's history when a session is imported; only Orca does so later (inferred).

### 3. ADR 0004 and "Who owns the session record", point 11: catching up never removes an item or changes a finished one

- **DM Bench:** what is already recorded and finished stays exactly as it is.
- **T3 Code:** has no catching up after its own turns (departure 2), and where it does refresh, for an imported thread that has not run, it changes saved messages: `apps/server/src/project/AgentSessionImporter.ts:316-320`: "const changed = thread.messages.flatMap((message, index) => stored[index]?.role === message.role && stored[index]?.text === message.text ? [] : messageEvents({ threadId, index, message }),".
- **Orca:** revises rows that already exist, finished or not: `src/main/claude/transcripts/claude-transcript-import-batches.ts:68-69`: "if (existing && row.kind === 'item') { batch.revise(row, { canonicalItemId: existing.itemId, revision: existing.revision })". Importing an adopted conversation can replace the chat's rows with the harness's (`src/main/native-chat/agent-session-wire/acquisition/structured-agent-session-adopted-import.ts:152`: "kind: 'epoch-replace',"), which removes rows that are not in the new set (`agent-session-journal/journal-domain-context-replacement.ts:145`).
- **Class:** neither, solved differently. Both let the harness's history correct what was saved.
- **What forced it:** nothing recorded. The review ticket (issue 23, finding 22) later noted that the resolution "took 'adds and completes' from Orca and left out that Orca also revises an existing row"; issue 25 reopens it.
- **Following the apps would be:** when the harness's history holds a different version of an item the app read back, the app takes the harness's version (inferred).

### 4. ADR 0004 and "Who owns the session record", point 4: a rewind removes nothing and marks the later Session Items as rewound

- **DM Bench:** when a Session is rewound, the later items stay in the Session Record, marked as rewound.
- **T3 Code:** marks. The rewound runs (a run is one Turn's work) get the status "rolled_back" and stay saved: `apps/server/src/orchestration-v2/CheckpointRollbackService.ts:648`: "payload: { ...run, status: \"rolled_back\", completedAt: now }," and `:486`: "// Rolled-back turns remain in audit history but no longer exist in the provider conversation." The mark sits on the run, not on each item, and the screen hides such items (read in code).
- **Orca:** deletes. `src/main/native-chat/agent-session-journal/journal-domain-rewind-removal.ts:103`: "db.prepare(`DELETE FROM journal_items WHERE session_id=? AND epoch=?". What stays is a tombstone (the item's id and a version number, no content), written at `:93`. A second remover for special rows deletes too (`journal-domain-item-removal.ts:96`).
- **Class:** T3 Code only. The example named to Daniel is correct: T3 Code marks, Orca deletes.
- **What forced it:** nothing recorded. ADR 0004 states it with the comparison "where Orca deletes them"; no reason and no words of Daniel on keeping the items are recorded.
- **Following the apps would be:** the apps differ; what they share is that rewound items are no longer shown as part of the conversation (inferred).

### 5. ADR 0004 and "Who owns the session record", point 4: a fork is a new Session with its own copy of the record up to the fork point

- **DM Bench:** forking makes a new Session that holds a copy of the earlier items.
- **T3 Code:** does not copy. The new thread points back and shows the original's history through that pointer: `apps/server/src/orchestration-v2/ProjectionStore.ts:10255`: "// A run fork shows its source's history through the fork run without copying it, and every". Deleting the original then has to spare what a fork still shows (`docs/user/background-service.md:100`: "anything a live fork still shows stay").
- **Orca:** copies the items into the new chat: `src/main/native-chat/agent-session-journal/journal-fork-stage-page.ts:150`: "const names = insertJournalDomainItemRows(" (inserted under the new chat's id, `:151-152`).
- **Class:** Orca only. T3 Code shares the original's rows.
- **What forced it:** nothing recorded. The resolution's comparison table showed both ways ("New thread that points back to the original" / "New session with a copy"); no reason for choosing the copy is written.
- **Following the apps would be:** the apps differ; what they share is that a fork is a new conversation in the list that shows the history up to the fork point and leaves the original unchanged (inferred).

### 6. ADR 0013 and "Who owns the session record", point 7: a Session keeps every Harness Conversation it has used, and switching back resumes the earlier one

- **DM Bench:** earlier Harness Conversations stay on the Session and are resumed where that still works.
- **T3 Code:** does this. It keeps one "provider thread" per harness conversation and looks the earlier one up on switching back: `apps/server/src/orchestration-v2/Orchestrator.ts:10791-10797`: "const targetProviderThread = isProviderSwitch && !canResumeAcrossInstances ? rootProviderThreadsForProvider(projection, modelSelection.instanceId, ...)[0]".
- **Orca:** keeps the old one only until the new harness has accepted a Turn. A switch empties the list (`src/main/runtime/agent-session/records/agent-session-record-provider-switch.ts:142`: "providerHandleChain: [],") and sets the old one aside in a pending handoff, which restores it if you switch straight back (`:50-68`) and is cleared afterwards (`delivery/structured-agent-session-handover.ts:105`: "await ctx.clearProviderHandoff?.()"). After that, switching back starts a new conversation with an excerpt (inferred from those lines).
- **Class:** T3 Code only.
- **What forced it:** nothing recorded beyond the session's reason in the point: "Keeping only the current one later would need no change to stored data; the other direction would."
- **Following the apps would be:** the apps differ; both can return to the previous harness conversation immediately after a switch that nothing has used yet (inferred).

### 7. "What the session view looks like", point 5: the sidebar lists Projects with their Sessions underneath

- **DM Bench:** Sessions are grouped under their Project.
- **T3 Code:** by default one list across all Projects, sorted into sections by state: `apps/web/src/components/Sidebar.tsx:2541`: "const items: SidebarListItem[] = [{ kind: \"marker\", marker: \"pinned-header\" }];" followed by active and working rows (`:2545-2550`), with headers "Pinned", "Working", "Snoozed", "Settled" (`:4340-4413`). Grouping into project folders is an opt-in setting, off at first: `packages/contracts/src/settings.ts:609`: "boringSidebarEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),".
- **Orca:** groups by repository by default, with each chat's row under its worktree (a worktree is a separate checkout folder of the same repository): `src/shared/orca-profiles/constants.ts:136`: "groupBy: 'repo',". It also has a flat "Threads" list, off unless enabled.
- **Class:** Orca only. A judgement call: T3 Code has the grouping as an option.
- **What forced it:** a sentence of `VISION.md`, line 21: "I have available a sidebar on the left in which I can create new projects, open projects, create chat sessions in the projects". The point itself records no reason.
- **Following the apps would be:** the apps differ; both can show Sessions grouped by Project, one by default and one as a setting (inferred).

### 8. "What the session view looks like", point 5: the changed files' diffs open in a panel on the right (not inline in the conversation)

- **DM Bench:** the card opens the diffs beside the conversation.
- **T3 Code:** does this: `apps/web/src/components/chat/useRightPanelActions.ts:346`: "useRightPanelStore.getState().open(activeThreadRef, \"diff\");".
- **Orca:** shows diffs inside the conversation: inline diff cards in the work, and the changed-files card expands to its patches (`src/renderer/src/components/native-chat/tools/diffs/NativeChatTurnDiffRollup.tsx:57`: "const { open, setOpen } = useNativeChatDisclosure(disclosureKey, false)"). Its open-file action opens the file's current version in an editor, not a diff (`files/use-native-chat-changed-file-open.ts:35`: "tooltip: t('components.native-chat.tool.openCurrentFile', '{{action}} (current version)', {").
- **Class:** T3 Code only.
- **What forced it:** nothing recorded. Part of variant A, "not commented on separately by Daniel".
- **Following the apps would be:** the apps differ; both can show a Turn's diff without leaving the Session (inferred). Point 5's card (from Orca) together with this panel (from T3 Code) is a mix of the two apps.

### 9. "What the session view looks like", point 5: a card under the answer lists the files the Turn changed

- **DM Bench:** each finished answer carries a changed-files card.
- **T3 Code:** has no such card in the web and desktop conversation. A file change is a row inside the folded work with an "Open diff" button (`apps/web/src/components/chat/V2ItemInspector.tsx:497`: "<T>Open diff</T>"). Searched `apps/web/src/components` for `DiffStatLabel`, "changed files", `ChangedFiles` and `turnDiffSummaries`: the per-Turn summaries reach the conversation only to number rewind points (`MessagesTimeline.logic.ts:2010-2013`).
- **Orca:** has the card, on by default: `src/shared/settings/default-native-chat-settings.ts:20`: "nativeChatTurnDiffSummary: true," drawn by `tools/diffs/NativeChatTurnDiffRollup.tsx:142`: "{t('components.native-chat.turnDiff.changedFiles', '{{count}} changed files', {".
- **Class:** Orca only.
- **What forced it:** nothing recorded. It is part of variant A, which was chosen as a whole; the point says it was "not commented on separately by Daniel".
- **Following the apps would be:** the apps differ; both show a file change as a row in the Turn's work (inferred).

### 10. "What the session view looks like", point 2: a Harness Request takes the place of the message box, with the answers the Harness offers

- **DM Bench:** while a permission, question or plan approval waits, the message box is replaced by it.
- **T3 Code:** keeps the message box. An approval is a card in the conversation (`apps/web/src/components/chat/MessagesTimeline.tsx:1841`: "<TimelinePendingApprovalRow key={approval.requestId} approval={approval} />"), and the box below invites a message instead (`ChatComposer.tsx:5384`: ": gt`Send a message to decline and redirect the agent`"). A question is a panel docked above the box (`ChatComposer.tsx:5110`: "<ComposerPendingUserInputPanel").
- **Orca:** puts the card where the message box was: `src/renderer/src/components/native-chat/NativeChatStructuredSession.tsx:152`: "const composerShown = (prompt === null || promptsUnanswerable) && readFailure?.final !== true".
- **Class:** Orca only.
- **What forced it:** Daniel's own choice, as the resolution records his words: "this looks much better than a request card with the message box below it, as variants B and C have".
- **Following the apps would be:** the apps differ; both put the answer buttons on a card holding the request (inferred).

### 11. "What the session view looks like", point 4: rewound Session Items stay in place, dimmed and labelled as rewound

- **DM Bench:** after a rewind the later items remain visible where they were, greyed and labelled.
- **T3 Code:** hides them: `packages/shared/src/orchestrationV2Timeline.ts:78`: "if (run?.status === \"rolled_back\") return false;". One exception: a fork made before the rewind still shows that history (`apps/server/src/orchestration-v2/ProjectionStore.ts:2343-2344`: "// Run ordinals enforce the fork cutoff; this keeps later rollbacks from hiding // inherited history").
- **Orca:** deletes them: `src/main/native-chat/agent-session-journal/journal-domain-rewind-removal.ts:103`: "db.prepare(`DELETE FROM journal_items WHERE session_id=? AND epoch=?". In one other case, history rewound outside Orca, the earlier replies stay visible under a notice: `src/shared/agent-session/view/agent-session-host-status-rows.ts:14`: "\"Continued outside this chat. Earlier replies above are no longer in this conversation's history.\",". For a rewind done in Orca nothing shows them.
- **Class:** neither, solved differently.
- **What forced it:** Daniel's own choice, against the session's recommendation: "The recommendation was a single row (\"2 Turns rewound\") that opens; Daniel chose dimmed." No words of his are quoted.
- **Following the apps would be:** after a rewind in the app, the later messages disappear from the screen with no marker (inferred; T3 Code still keeps them saved).

### 12. ADR 0004 and "Who owns the session record", point 2: DM Bench assumes it is the only writer of a Harness Conversation and does not check this itself

- **DM Bench:** while a Session uses a Harness Conversation, DM Bench assumes nobody else continues it, and builds no check of its own.
- **T3 Code:** the same: I found no check of its own. It reacts only when a harness refuses (entry in part 3 on passing on a refusal). Searched `apps/server/src` and `packages/provider-*/src` for another/live/terminal writer wording; the only writer check found comes from Codex's own error (`apps/server/src/orchestration-v2/Adapters/CodexAdapter.ts:458`: "error.errorMessage.includes(\"already has an active writer\")").
- **Orca:** checks itself. Before starting the harness it asks whether a terminal may still be writing that conversation and refuses: `src/main/native-chat/agent-session-wire/host/structured-agent-session-host-types.ts:281`: "/** Throws while a terminal may still write the record's head conversation; run before a spawn. */", called at `acquisition/structured-agent-session-acquisition.ts:78`. It also keeps a lease (a saved claim of which process owns the conversation, `src/shared/agent-session/lifecycle/agent-session-record.ts:97-126`).
- **Class:** T3 Code only. Orca checks and refuses.
- **What forced it:** nothing recorded. The resolution says "This is a rule without a check of DM Bench's own" and gives no reason. (Its fact list quotes Anthropic: with two processes "messages from one of them can be missing".)
- **Following the apps would be:** the apps differ; both pass on a harness's own refusal, and only Orca adds a check before it starts (inferred).

### 13. ADR 0004, ADR 0013 and "Who owns the session record", point 12: when the Harness Conversation is gone, the Session stays readable and continues through a Handoff once Handoffs exist

- **DM Bench:** the same Session goes on in a fresh Harness Conversation that receives a Handoff.
- **T3 Code:** does this. When resuming fails it starts a fresh native session with a handoff: `apps/server/src/orchestration-v2/ProviderTurnStartService.ts:2916`: "yield* Effect.logWarning(\"Recovering provider context in a fresh native session\", {" (reason "resume_failed", `:2928`). It does not do so while another client is writing (`:2906-2913`).
- **Orca:** the chat stays readable from its own record and does not continue by itself; it says to start a new chat: `src/shared/agent-session/failures/agent-session-failure-words.ts:167-168`: "savedConversationMissing: (context, _fact, _surface, say) => joinSentences([say('savedConversationMissing', agent(say, context)), say('startNewChat')]),". I found no automatic fresh start.
- **Class:** T3 Code only for continuing. (Staying readable: both.)
- **What forced it:** an earlier decision: the Handoff of point 7 of the same ticket.
- **Following the apps would be:** the apps differ; both keep the old conversation readable from their own record (inferred).

### 14. ADR 0013 and "Who owns the session record", point 7: on switching back, DM Bench sends the Harness only the part of the Session it missed

- **DM Bench:** a resumed Harness Conversation gets only what happened since it was last used.
- **T3 Code:** does this. `apps/server/src/orchestration-v2/Orchestrator.ts:11134-11136`: "strategy: providerSwitchNeedsFullContext ? \"full_thread_summary\" : \"delta_since_target_last_seen\",".
- **Orca:** sends an excerpt of the whole chat since the last clear (`src/main/native-chat/agent-session-wire/operations/structured-agent-session-provider-handoff.ts:263-269`, `continuationContext({ beforeFence: currentFence + 1, ...` with no lower bound for the target harness), within 36,000 characters (`src/shared/agent-session/requests/agent-session-context-budget.ts:3`: "export const MAX_CONTEXT_CHARS = 36_000"). It does not keep the old conversation to send a difference to (departure 6).
- **Class:** T3 Code only.
- **What forced it:** an earlier decision: point 7's keeping of every Harness Conversation (departure 6).
- **Following the apps would be:** the apps differ; both send text taken from their own record, within a size budget (inferred).

### 15. "Who owns the session record", point 5: each Turn records its Harness, Model, options and usage

- **DM Bench:** every Turn's row says which Harness and Model ran it, with which options, and what it used.
- **T3 Code:** does this. A run (one Turn) stores `providerInstanceId` and the Model selection with its options (`packages/contracts/src/orchestrationV2.ts:975-976`: "providerInstanceId: ProviderInstanceId," / "modelSelection: ModelSelection,"; `packages/contracts/src/modelSelection.ts:12`: "options: Schema.optionalKey(ProviderOptionSelections),"), and the harness's own turn stores the model reported and token use (`orchestrationV2.ts:1568`: "tokenUsage: Schema.optional(OrchestrationV2ProviderTurnTokenUsage),"). The permission mode is kept on the thread, not per run.
- **Orca:** its turn row holds state, outcome, times and how full the context window is, and no Harness, Model or options: `src/shared/agent-session/journal/agent-journal-turn-lifecycle.ts:12`: "export type AgentJournalTurnLifecycle = {" (fields through `:37`), `:32`: "contextUsage?: AgentSessionContextUsage". It writes a separate divider row when the Model is switched (`src/shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch.ts:95`: "`model-switch:${fence}:...`").
- **Class:** T3 Code only.
- **What forced it:** nothing recorded. (VISION.md asks for usage "Tokens per LLM" and "Tokens per chat session", lines 99 and 100, but the record does not cite it.)
- **Following the apps would be:** the apps differ; what they share is that a change of Model can be read from the saved history (inferred).

### 16. ADR 0004, "Consequences": nothing is ever removed from a Session Record

- **DM Bench:** no rewind, cleanup or age limit takes items out of the record (deleting the whole Session aside).
- **T3 Code:** by default keeps them, and offers a setting, off at first, that deletes old tool calls, their output and reasoning: `packages/contracts/src/settings.ts:1550`: "deleteOldToolCalls: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),"; `apps/server/src/orchestration-v2/StepRetention.ts:123`: "DELETE FROM orchestration_v2_projection_turn_items"; `docs/user/background-service.md:94`: "then permanently deletes tool calls, their output and reasoning that nobody has needed for a while".
- **Orca:** removes items on a rewind (departure 4): `src/main/native-chat/agent-session-journal/journal-domain-rewind-removal.ts:103`: "db.prepare(`DELETE FROM journal_items WHERE session_id=? AND epoch=?".
- **Class:** T3 Code only, as far as T3 Code's default goes. A judgement call: see part 6.
- **What forced it:** nothing recorded.
- **Following the apps would be:** the apps differ; neither promises that the record never loses an item (inferred).

### 17. "Who owns the session record", point 5: messages, thinking, diffs and images are stored whole

- **DM Bench:** none of these four is cut when saved.
- **T3 Code:** cuts diffs before saving them. `apps/server/src/orchestration-v2/WireProjection.ts:33`: "const MAX_DETAIL_STRING_BYTES = 32_768;", used by `boundFileChangeForStorage` (`:359`: "/** Bound stored diffs to the client wire limit to avoid retaining invisible data in SQLite and heap. */"), which runs on the way into the database (`ProviderEventIngestor.ts:813`: "boundFileChangeForStorage("). Messages and reasoning: I found no cap on the way into the database. Large images the user attaches are shrunk before they are saved (`apps/web/src/lib/imageCompression.ts:543`: "const fitted = resize ? await fitImageFileToMaxEdge(file) : null;"). With the opt-in setting "Delete old tool calls" it later also deletes reasoning (departure 16).
- **Orca:** keeps them whole for chats it records live. A finished diff is saved with `journalPayload`, which never truncates (`src/main/native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds.ts:54`: "truncated: false"; `:23`: "// Running revisions retain previews; completed content remains whole."; used for diffs at `src/main/codex/structured/items/codex-structured-item-translation.ts:131`: "patch: journalPayload(patch)"). On import it does cut bulky parts, assistant prose excepted (`src/main/native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds.ts:151`: "/** Bound bulk-bearing blocks on import while keeping assistant prose whole. */").
- **Class:** Orca only. T3 Code cuts a diff at 32 KiB.
- **What forced it:** nothing recorded. The point states it without a reason.
- **Following the apps would be:** the apps differ on diffs; both keep message and thinking text of live Turns whole, as far as I found (inferred).

### 18. ADR 0013 and "Who owns the session record", point 7: the Handoff is stored in the Session Record as sent

- **DM Bench:** the exact text given to the newly started Harness Conversation is saved.
- **T3 Code:** does this. `packages/contracts/src/orchestrationV2.ts:1513-1514`: "summaryMessageId: Schema.NullOr(MessageId)," / "summaryText: Schema.String," in the saved handoff record, with what was left out and whether it arrived (`:1515-1537`).
- **Orca:** builds the text when it sends and does not save it. `src/main/native-chat/agent-session-wire/delivery/structured-agent-session-handover.ts:87-91` adds `providerHandoffText` to the outgoing message only, while the saved row is prepared from the user's own `body` (`:135-140`: "const prepared = await ctx.journal.prepareHandover({ clientMessageId, fence, turnScope: scope, body })"). I found no other write of that text.
- **Class:** T3 Code only.
- **What forced it:** nothing recorded in the resolution. ADR 0013 states it without a reason.
- **Following the apps would be:** the apps differ; what they share is that the Handoff can be rebuilt from the app's own record (inferred).

### 19. "What the session view looks like", point 5: the todo list is docked above the message box

- **DM Bench:** the current todo list stays pinned above the box.
- **T3 Code:** shows each todo update as a row in the conversation (`apps/web/src/session-logic.ts:504`: "// Each todo update is a quiet row where the agent wrote it; it opens to every step.") and has a task section in a details card that is hidden by default (`apps/web/src/components/chat/threadDetailsItems.ts:31`: "{ id: \"tasks\", label: msg(\"Agent tasks\"), defaultVisible: false },"). I found no dock at the message box.
- **Orca:** docks it: `src/renderer/src/components/native-chat/tools/tasks/NativeChatDockedTaskList.tsx:28`: "? createPortal(<NativeChatTaskList list={list} presentation=\"composer\" />, traySlot.slot)".
- **Class:** Orca only.
- **What forced it:** nothing recorded. Part of variant A, "not commented on separately by Daniel".
- **Following the apps would be:** the apps differ; both show the todo list's steps inside the conversation as well (inferred).

### 20. "Who owns the session record", point 11: DM Bench marks where a Session was continued outside DM Bench

- **DM Bench:** the record shows the place where work happened elsewhere.
- **T3 Code:** nothing of the kind. Searched `apps/server/src`, `apps/web/src` and `packages/*/src` for "continued outside", "outside T3" and "externally changed" wording with thread, session or history: no hit.
- **Orca:** does this with a divider: `src/shared/agent-session/view/agent-session-host-status-rows.ts:11`: "'continued-outside': 'Continued outside this chat.',".
- **Class:** Orca only.
- **What forced it:** nothing recorded.
- **Following the apps would be:** the apps differ; T3 Code has no such mark because it does not read outside work back (inferred).

### 21. "Who owns the session record", point 5: raw harness messages are kept only for rows the Harness Adapter does not understand

- **DM Bench:** an unknown harness message becomes a row that keeps the raw message; known ones keep no raw copy in the record.
- **T3 Code:** has no "unknown" row. Its list of item types (`packages/contracts/src/orchestrationV2.ts`, from `:2075`) has none; an unknown tool becomes "dynamic_tool" with untyped input and output (`:2493`: "type: Schema.Literal(\"dynamic_tool\"),"). Raw harness traffic goes to a separate log file outside the thread (`apps/server/src/config.ts:182`: "providerEventLogPath: join(providerLogsDir, \"events.log\"),"; `Adapters/ClaudeAdapter.ts:1385`, `makeClaudeAgentSdkProtocolLogger`).
- **Orca:** does this. An unhandled frame becomes a status row that keeps the raw payload, size-limited: `src/main/native-chat/agent-session-wire/providers/unhandled-provider-frame.ts:106`: "export function unhandledProviderFrameJournalItem("; the limit is `agent-session-journal/item-lifecycle/journal-payload-bounds.ts:29`: "export const PROVIDER_FRAME_PAYLOAD_LIMITS: JournalPayloadLimits = { inlineHeadBytes: 16 * 1024 }".
- **Class:** Orca only.
- **What forced it:** an earlier decision: the contract's "unknown row" of "The contract between DM Bench and a harness" (issue 5, point 9), which the point names.
- **Following the apps would be:** the apps differ; neither copies every raw message into the history a user sees (inferred).

### 22. "Who owns the session record", point 6: every message records through what it was sent (the Window, a named Remote, or the interface for agents)

- **DM Bench:** the message says which device or interface it came in through, with the Remote named.
- **T3 Code:** records the kind of channel, not which device: `packages/contracts/src/orchestrationV2.ts:107-113`: "OrchestrationV2CreationSource = Schema.Literals([ \"web\", \"mobile\", \"mcp\", \"provider\", \"server\", ])".
- **Orca:** records the device: `src/shared/agent-session/journal/agent-journal-typed-by.ts:8-19`: "export type AgentJournalTypedBy = | { by: 'host' } | { by: 'device' deviceId: string ... computer?: string phone?: string } | { by: 'agent'; ...".
- **Class:** Orca only. T3 Code can tell web from phone from agent interface, not one phone from another.
- **What forced it:** nothing recorded.
- **Following the apps would be:** both record whether a person or an agent interface sent the message; naming the device is Orca's addition (inferred).

## 3. Follows both apps

### ADR 0004 and point 1: DM Bench keeps its own Session Record, and everything it shows comes from it

- **Class:** both.
- T3 Code: `docs/internals/01_architecture.md:32`: "Orchestration state is decided as events, and persisted projections are the source of truth once".
- Orca (chat without a terminal): `src/main/native-chat/agent-session-journal/database/journal-host-database.ts:24`: "return join(stateDirectory, 'agent-session-domain.db')". Its terminal-backed chats instead read the harness's transcript files (`docs/site/content/docs/agents/native-chat.mdx:12`), a surface DM Bench rules out.

### Point 1: a Harness Conversation is the Harness's working memory, which the Session only points to

- **Class:** both.
- T3 Code: `packages/contracts/src/orchestrationV2.ts:1448`: "nativeThreadRef: Schema.NullOr(OrchestrationV2ProviderRef),".
- Orca: `src/shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle.ts:41-42`: "/** The provider's own conversation id: Claude's session id, Codex's thread id. */ nativeId: string".

### Point 2: a Harness Adapter passes on a refusal when the harness itself reports a second writer

- **Class:** both (seen for Codex in each).
- T3 Code: `apps/server/src/orchestration-v2/Adapters/CodexAdapter.ts:10407`: "? new ProviderAdapter.ProviderAdapterThreadInUseError({".
- Orca: `src/main/codex/structured/threads/codex-structured-thread-open.ts:203`: "new AgentSessionAcquisitionRefusal(error.message, 'conversationOpenElsewhere'),".

### ADR 0004 and point 3: deleting a Session deletes the Session Record and leaves the Harness's files alone

- **Class:** both.
- T3 Code: `docs/user/background-service.md:100` (about its own pruning): "The provider's own session files are separate and are not changed."; thread deletion is planned in `apps/server/src/orchestration-v2/ThreadDeletion.ts:17` and purged by `ProjectionMaintenance.ts:813`, and I found no call there that deletes a harness's transcript. Deleting a harness's own session is a separate action: `apps/server/src/provider/AcpRegistrySessions.ts:403`: "message: \"Delete the imported T3 thread before deleting its native ACP session.\",".
- Orca: `src/main/native-chat/chat-deletion/orca-chat-delete.ts:3-4`: "its journal rows page out in the background. Workers it started, memory, items, connector threads // and the agent's own transcript stay."

### ADR 0004 and point 4: the Session Record is one line of items in order, with no tree of branches inside a Session

- **Class:** both.
- T3 Code: every item carries a position, `packages/contracts/src/orchestrationV2.ts:2102`: "ordinal: NonNegativeInt,"; a fork is a separate thread (`:259`: "relationshipToParent: Schema.NullOr(Schema.Literals([\"fork\", \"subagent\"])),").
- Orca: `src/main/native-chat/agent-session-journal/database/journal-domain-schema-001.ts:93` and `:97`: "CREATE TABLE journal_items (" ... "ordinal INTEGER NOT NULL,".

### Point 5: a single tool output has a high safety limit that keeps its start and end and records the original size

- **Class:** both.
- T3 Code: `apps/server/src/orchestration-v2/toolItemStorage.ts:17`: "const MAX_STORED_TEXT_LENGTH = 128 * 1024;" and `:28`: "return `${head}\n[${text.length - head.length - tail.length} characters removed]\n${tail}`;" (an MCP app's own call is exempt, `:60`).
- Orca: `src/main/native-chat/agent-session-journal/journal-tool-output-cap.ts:14`: "export const JOURNAL_TOOL_OUTPUT_CAP_BYTES = 64 * 1024"; the marker says "output truncated when saved, N bytes in total" (`:17`).

### Point 5: thinking a Harness keeps encrypted stays in its Harness Conversation

- **Class:** both (each takes only readable thinking text).
- T3 Code: `apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:10969`: "block.type === \"thinking\" && block.thinking.trim().length > 0 ? [block.thinking] : [],".
- Orca: `src/main/claude/structured/journal/claude-structured-item-translation.ts:180`: "return part?.type === 'thinking' && thinking ? [thinking] : []".

### Point 6: every message records who sent it (a user, another Session, or an outside sender)

- **Class:** both, with a limit: neither app names the person typing at the Host's own window (part 6).
- T3 Code: `packages/contracts/src/orchestrationV2.ts:104`: "export const OrchestrationV2Actor = Schema.Literals([\"user\", \"agent\", \"system\"]);", `:1775`: "senderThreadId: Schema.optional(ThreadId),", and a guest's name (`packages/contracts/src/composerContext.ts:323`: "name: TrimmedNonEmptyString...").
- Orca: `src/shared/agent-session/journal/agent-session-journal-types.ts:85-87`: "/** Present on a message another agent sent through Orca; absent, the person's. ... */ from?: AgentMessageSource"; a paired device's account name (`agent-journal-typed-by.ts:8-19`).

### Point 6: a Session records its parent Session and whether it is a fork or was started by that Session

- **Class:** both.
- T3 Code: `packages/contracts/src/orchestrationV2.ts:258-259`: "parentThreadId: Schema.NullOr(ThreadId), relationshipToParent: ...[\"fork\", \"subagent\"]", and `delegatedFrom` for agent-started threads (`:632`).
- Orca: `src/shared/agent-session/lifecycle/agent-session-record.ts:174`: "forkedFrom?: AgentSessionForkedFrom"; which chat started a worker is kept in its orchestration database, not on the chat's record (`src/main/runtime/orchestration/db/orchestration-records.ts:306`: "creator_orca_session_id: OrcaSessionId | null").

### ADR 0013 and point 7: a switch to a Harness with nothing to resume starts a fresh Harness Conversation with a text Handoff from the Session Record, never a translated file

- **Class:** both.
- T3 Code: `docs/user/portable-handoffs.md:3`: "When you switch providers mid-thread, continue after a portable restart, or fork a thread the provider cannot resume natively, T3 Code transfers a budgeted selection of conversation history to the new provider session." Only its Codex adapter also takes history directly (`Adapters/CodexAdapter.ts:10453`: "injectHistory: Effect.fn(\"CodexAdapter.injectHistory\")(").
- Orca: `src/main/native-chat/agent-session-wire/operations/structured-agent-session-provider-handoff.ts:256-263`: "/** Builds a budgeted prior-conversation excerpt for the first ordinary turn after a harness switch. */" from `journal.reads.continuationContext`.

### Point 7: a Model switch inside one Harness stays in the same Harness Conversation where the Harness allows it

- **Class:** both.
- T3 Code: `apps/server/src/orchestration-v2/ProviderSessionTransitionPolicy.ts:77`: "return { type: \"switch_model_in_session\" };" (other outcomes of the same function restart and resume, or start fresh with a handoff).
- Orca: `src/main/claude/structured/launch/claude-structured-options.ts:159`: "? () => session.connection.setModel(input.value, { timeoutMs })".

### Point 8: the Session Record lives on the Host alone; a Remote keeps a copy it can throw away

- **Class:** both.
- T3 Code: `docs/internals/01_architecture.md:10-11`: "**Server (`apps/server`).** Owns provider processes, terminals, Git, checkpoints, durable state, and project files."
- Orca: `docs/site/content/docs/mobile.mdx:8`: "the paired desktop remains the source of truth."

### Point 8: drafts and unsent messages live on the Remote and are not part of the record until the Host accepts them

- **Class:** both.
- T3 Code: `docs/user/composer.md:56`: "Mobile keeps local copies of draft attachments so you can preview them and queue messages offline."
- Orca: `docs/site/content/docs/mobile.mdx:96`: "When the desktop is unreachable, chat sends queue on the phone and send in order when it reconnects."

### Point 8: every change to the record gets a running number, and a returning Remote asks for everything after the last one it saw

- **Class:** both. Both also pair the number with an identity of the history it counts, which this point does not mention (part 6).
- T3 Code: `docs/internals/09_connection-runtime.md:83`: "A replay cursor is a sequence number plus the `eventLogId` it came with."
- Orca: `src/shared/agent-session/journal/agent-session-journal-identity.ts:5-8`: "export type AgentJournalCursor = { epoch: string sequence: number }".

### Point 8: a Remote that is too far behind loads a fresh copy

- **Class:** both.
- T3 Code: `apps/server/src/orchestration-v2/ThreadStream.ts:128`: "/** Bound event count and encoded bytes; replace excessive replay with one current snapshot. */".
- Orca: `src/main/native-chat/agent-session-journal/replay/journal-cursor.ts:1`: "// Cursors from replaced epochs require a fresh snapshot; partial replay would mix timelines."

### Point 9: a Session reads another Session through its Session Record, never through a harness's files

- **Class:** both.
- T3 Code: `apps/server/src/mcp/toolkits/orchestrator/tools.ts:267`: "Read any thread by id. View `messages` (default) or `activity` (all items)."
- Orca: `src/cli/specs/agent-conversations.ts:39`: "Reads the conversation, not a terminal screen: a chat's history, or a terminal agent's own transcript." (Its terminal agents have no record; DM Bench has no terminal agents.)

### Point 9: a message from a Session names that Session as its sender (how Sessions reach each other is designed later)

- **Class:** both.
- T3 Code: `packages/contracts/src/orchestrationV2.ts:795`: "[T3 Code: the agent in T3 thread ${JSON.stringify(message.senderThreadId)} sent this message, not the user.]".
- Orca: `src/shared/agent-session/journal/agent-session-journal-types.ts:87`: "from?: AgentMessageSource" (with every sender, `agent-session-message-source.ts:88-93`).

### Point 10: an imported session becomes a normal Session: its history is read into a Session Record and DM Bench continues that Harness Conversation itself

- **Class:** both.
- T3 Code: `apps/server/src/project/AgentSessionImporter.ts:425-427`: "nativeThreadRef: { driver, nativeId: nativeThreadId," binds the harness's conversation to the new thread. It imports message text only, and can leave out earlier messages (`:142`: "earlier ... not imported").
- Orca: `docs/site/content/docs/migrate-from-conductor.mdx:132`: "To continue a Claude Code or Codex conversation as a chat, choose **Resume in New Chat** from the session's menu instead." (The same page's **Resume** runs it in a terminal without importing.)

### Point 12, first half: a Session whose Harness Conversation is gone stays fully readable

- **Class:** both (both read from their own record).
- T3 Code: `docs/internals/00_glossary.md:15`: "The durable conversation and work history for a project. Survives provider process exits."
- Orca: `src/main/native-chat/agent-session-journal/database/journal-host-database.ts:24` (the chat's own database); the missing conversation is only an error when it tries to continue (`src/shared/agent-session/failures/agent-session-failure-words.ts:167`).

### Point 12: DM Bench says so when the Harness Conversation is gone

- **Class:** both.
- T3 Code: adds a row to the thread: `apps/server/src/orchestration-v2/ProviderTurnStartService.ts:2449`: "title: \"Recovered context\",".
- Orca: `src/shared/agent-session/failures/agent-session-failure-copy.ts:38`: "savedConversationMissing: \"{{agent}} couldn't find this chat's saved conversation.\",".

### "What the session view looks like", point 1: one centred column, the user's message a bubble on the right, the answer plain text

- **Class:** both.
- T3 Code: `apps/web/src/index.css:1141-1145`: ".chat-content-lane { margin-inline: auto; ... max-width: var(--chat-content-max-width);" and `components/chat/TimelineUserMessageRow.tsx:1149`: "className=\"group @container flex flex-col items-end gap-1\"".
- Orca: `src/renderer/src/components/native-chat/appearance/native-chat-appearance-style.ts:60`: "'mx-auto flex w-full max-w-(--chat-content-max-width) flex-col gap-4 px-[5px]'" and `messages/rows/NativeChatUserBubble.tsx:15`: "'min-w-0 max-w-[80%] rounded-xl border ...'".

### Point 1: a finished Turn folds all its work behind one line ("Worked for 3m 12s") and shows the answer

- **Class:** both.
- T3 Code: `apps/web/src/components/chat/MessagesTimeline.logic.ts:1581`: "? resolve(msg`Worked for ${{ duration }}`)".
- Orca: `src/shared/native-chat/transcript/turns/native-chat-turn-status.ts:27`: "workedFor: 'Worked for {{value0}}',", folded by `transcript/folding/native-chat-turn-fold.ts:296`: "export function nativeChatTurnFold({".

### Point 1: opening the line shows thinking and tool calls as rows

- **Class:** both (both group consecutive tool calls under one summary row, as DM Bench's prototype A also did).
- T3 Code: `apps/web/src/components/chat/MessagesTimeline.logic.ts:2581`: "const groupedEntries = [timelineEntry.entry];", which then collects the following work entries into one row that opens (`:2584-2589`).
- Orca: `src/shared/native-chat/transcript/folding/native-chat-work-run.ts:70`: "if (open.length > 1 && hasCall) {" (adjacent work rows, thoughts included, become one run that opens).

### Point 5: a sidebar mark for working, waiting for the user, and finished and unread

- **Class:** both.
- T3 Code: `apps/web/src/components/sidebar/SidebarThreadRow.tsx:750`: ": gt({ context: \"thread status\" })`Working`," and `:807`: "label: gt({ context: \"thread status\" })`Done`," (shown when unread; `Approval` and `Input` labels sit between).
- Orca: `src/renderer/src/components/agent/status/AgentStateDot.tsx:152`: "// Unread completions stand out in emerald; read completions settle quietly." and `:186`: "// Blocked waits on the user like waiting/permission, so it shares the needs-you glyph; red stays for failed." (working is a spinner, `:135`).

### Point 5: the message box carries the Harness Options for Model, thinking level and permission mode

- **Class:** both.
- T3 Code: `apps/web/src/components/chat/ComposerControlsBar.tsx:187`: "<ComposerModelPicker" (Model and effort), with the permissions choices in `runtimeModeConfig.ts:23-38` ("Supervised", "Auto-accept edits", ...).
- Orca: `src/renderer/src/components/native-chat/composer/controls/NativeChatComposerActions.tsx:244`: "<NativeChatComposerPermissionPicker" and `:295`: "<NativeChatSessionOptionPickers".

### Point 5: a button back to the latest message when scrolled away from the end

- **Class:** both (the label differs).
- T3 Code: `apps/web/src/components/chat/TimelineOverlays.tsx:46`: "<T>Scroll to end</T>".
- Orca: `src/renderer/src/components/native-chat/viewport/scroll/NativeChatJumpToLatest.tsx:26`: "const name = label ?? t('components.native-chat.jumpToLatest', 'Jump to latest')".

## 4. No decision to compare

- ADR 0013 and point 7: Handoffs are built with the second Harness, so vertical slice 1 has none; how much a Handoff contains and whether Codex and Pi get history directly is decided then. Scheduling and a deferral.
- "What the session view looks like", point 3: Stop while a Harness Request is open is not decided; handed to issue 11.
- Point 6: variants B and C were seen and not chosen. It records the alternatives to point 1; what was chosen is compared under points 1 to 5.
- Point 7: Daniel tried the prototype on the Pixel 6 ("it was good"); the smoothness check is handed to issue 14.
- Point 8: the prototype gets no fixes, and the blank moments are to be fixed in the real interfaces. About how the work is done, with a defect handed on.

## 5. Corrections

No sentence about the apps in ADR 0004, ADR 0013 or the two resolutions was found to be flatly wrong. The named example (a rewind: T3 Code marks, Orca deletes) holds. These sentences are incomplete:

1. Issue 6, comparison table, "Catching up": "None after terminal use or a crash; import takes visible text once". T3 Code can take an imported transcript again: `apps/server/src/project/AgentSessionImporter.ts:302-303`: "// A transcript can change after the import. A thread without runs holds only // imported history, so it takes the changed messages; record the transcript".
2. Issue 6, table, "Tool output": "diffs at 32 KiB" is right, but the cited `toolItemStorage.ts` does not cover diffs. The cap is `apps/server/src/orchestration-v2/WireProjection.ts:33`: "const MAX_DETAIL_STRING_BYTES = 32_768;", applied at `ProviderEventIngestor.ts:813`.
3. Issue 6, table, "Rewind": T3 Code's rolled-back turns "remain in audit history". True for the rewind itself; with the opt-in setting "Delete old tool calls", old tool calls, output and reasoning are deleted (`apps/server/src/orchestration-v2/StepRetention.ts:123`: "DELETE FROM orchestration_v2_projection_turn_items").
4. Issue 6, table, "Sender": "Creator, source and sending thread per message" and "Where it was typed, with device". T3 Code also records a guest's name (`packages/contracts/src/composerContext.ts:323`); Orca also records agent senders (`src/shared/agent-session/journal/agent-session-journal-types.ts:87`: "from?: AgentMessageSource") and a paired device's account name (`agent-journal-typed-by.ts:8-19`).
5. Issue 6, table, "Second writer", Orca: "Refuses to send while a terminal may still write". It also passes on Codex's own refusal (`src/main/codex/structured/threads/codex-structured-thread-open.ts:203`: "new AgentSessionAcquisitionRefusal(error.message, 'conversationOpenElsewhere'),").
6. Issue 10, comparison table, "Permission request", T3 Code: "Inline in the conversation, message box stays". True for permissions; T3 Code's questions are a panel docked above the box (`apps/web/src/components/chat/ChatComposer.tsx:5110`: "<ComposerPendingUserInputPanel").
7. Issue 10: "In these three flows none of the apps showed the turns again, so point 4 follows none of them. One other case, read in Orca's code..." There is a second case, in T3 Code: a fork made before the rewind still shows that history (`apps/server/src/orchestration-v2/ProjectionStore.ts:2343-2344`: "// Run ordinals enforce the fork cutoff; this keeps later rollbacks from hiding // inherited history while retaining cancellation evidence for undelivered input.").

## 6. Not read, not found, unsure

**Not opened or not done**

- Neither app was run. Every statement is from code or a design note.
- The session view was compared with the apps' desktop and web interfaces only, not their phone apps.
- Orca's terminal and terminal-backed chat were left aside, since DM Bench rules out a terminal.
- "Deleting a Session leaves the harness's files" (both) rests for T3 Code on finding no call that deletes them; the quoted lines are about neighbouring behaviour.
- The checks on size caps, second writers and catching up looked mainly at the Claude and Codex code, not at every harness.
- I did not open the screenshots of the 24 December run or the prototype branch. That prototype A groups commands (the "both" on point 1 of the session view, opening the fold) comes from `references/snapshots/2026-12-24/session-view-e2e/report.md:36`.

**Absence claims that are searches, not proof**

- T3 Code has no check of its own for a second writer (entry 12).
- T3 Code reads no history back after its own Turns (entry 2) and marks nothing as continued outside (entry 20).
- Orca saves no copy of the Handoff text (entry 18) and starts no fresh conversation by itself when one is gone (entry 13).
- T3 Code has no changed-files card under the answer (entry 9) and no todo dock at the message box (entry 19), on web and desktop. The 24 December run of T3 Code 0.1.15 showed no card either, but its report gives "the change was committed" as the circumstance, so the run does not settle it; the code does.
- Neither app caps message or thinking text of a live Turn (entry 17).
- T3 Code's note `docs/user/question-attachments.md:14` says attachments are "cleaned up when you revert past or delete the thread". I found the cleanup for deletion and queue edits, not for a rewind, so entry 4 does not rely on the note.

**Judgement calls in the classes**

- Entry 1 (item identity, "Orca only"): Orca's own comment says ids are not identity for Codex, so for Codex it could read "neither".
- Entry 3 (never change a finished item, "neither"): T3 Code has almost nothing to compare, since it rarely reads history back.
- Entry 7 (sidebar, "Orca only"): T3 Code offers project folders as a setting.
- Entry 16 (nothing is ever removed, "T3 Code only"): T3 Code does it only while its deletion setting stays off. Read strictly it is "neither".
- "Who sent it" (point 6, "both"): neither app names the person at the Host's own window; T3 Code names guests and Orca names paired devices' accounts. If "a named user" is meant to cover the owner, neither app does that.
- "Started by that Session" (point 6, "both"): Orca keeps it in its orchestration database, not on the chat's record.
- "Running number" (point 8, "both"): both apps also pair the number with an identity of the history it counts (T3 Code an event log id, Orca an epoch), which DM Bench's point does not include. Issue 26 asks about it.

## Progress

One line per decision. A point or ADR sentence with several separable decisions has one line per decision. ADR sentences that record the same decision as a point share its line.

- [done: both] ADR 0004 + 6.1a: DM Bench keeps its own Session Record; everything shown comes from it
- [done: both] 6.1b: a Harness Conversation is only working memory the Session points to
- [done: T3 Code only] ADR 0004 + 6.2a: DM Bench assumes it is the only writer and does not check itself
- [done: both] 6.2b: a Harness Adapter passes on a refusal when the harness reports a second writer
- [done: both] ADR 0004 + 6.3: deleting a Session deletes the record and leaves the harness's files
- [done: both] ADR 0004 + 6.4a: the record is one line, no tree of branches
- [done: T3 Code only] ADR 0004 + 6.4b: nothing is removed; a rewind marks later items as rewound
- [done: Orca only] ADR 0004 + 6.4c: a fork is a new Session with its own copy up to the fork point
- [done: T3 Code only] ADR 0004 + 6.4b-general: nothing is ever removed from a Session Record
- [done: Orca only] 6.5a: messages, thinking, diffs and images are stored whole
- [done: both] 6.5b: a single tool output has a high safety limit, keeps start and end, records original size
- [done: T3 Code only] 6.5c: each Turn records its Harness, Model, options and usage
- [done: Orca only] 6.5d: raw harness messages kept only for unknown rows
- [done: both] 6.5e: encrypted thinking stays in the Harness Conversation
- [done: both] 6.6a: every message records who sent it
- [done: Orca only] 6.6b: every message records through what it was sent
- [done: both] 6.6c: a Session records its parent Session and whether fork or started by it
- [done: both] ADR 0013 + 6.7a: switching to a Harness with nothing to resume starts fresh with a text Handoff from the record, never a translated file
- [done: T3 Code only] ADR 0013 + 6.7b: the Handoff is stored in the record as sent
- [done: T3 Code only] ADR 0013 + 6.7c: a Session keeps every Harness Conversation and switching back resumes it
- [done: T3 Code only] ADR 0013 + 6.7d: on switching back only the missed part is sent
- [done: both] 6.7e: a Model switch inside one harness stays in the same Harness Conversation
- [done: no decision to compare] ADR 0013 + 6.7f: Handoffs come with the second harness; size and direct history decided later
- [done: both] 6.8a: the record lives on the Host alone; a Remote keeps a copy it can throw away
- [done: both] 6.8b: drafts and unsent messages live on the Remote, not in the record until the Host accepts
- [done: both] 6.8c: every change gets a running number; a returning Remote asks for everything after it
- [done: both] 6.8d: a Remote too far behind loads a fresh copy
- [done: both] 6.9a: a Session reads another Session through its record, never through harness files
- [done: both] 6.9b: a message from a Session names it as sender; reaching designed later
- [done: both] 6.10: an imported session becomes a normal Session and DM Bench continues that Harness Conversation
- [done: Orca only] ADR 0004 + 6.11a: catching up reads history back when the Harness Conversation holds more
- [done: Orca only] ADR 0004 + 6.11b: adds missing and completes unfinished items, matched by the harness's own id kept on every item
- [done: neither, solved differently] ADR 0004 + 6.11c: catching up never removes an item or changes a finished one
- [done: Orca only] 6.11d: marks where a Session was continued outside DM Bench
- [done: T3 Code only] ADR 0004 + ADR 0013 + 6.12a: a gone Harness Conversation leaves the Session readable and it continues through a Handoff
- [done: both] 6.12a-readable: a Session whose Harness Conversation is gone stays readable
- [done: both] 6.12b: DM Bench says so when it happens
- [done: both] 10.1a: one centred column, user bubble on the right, answer as plain text
- [done: both] 10.1b: a finished Turn folds its work behind one line with the duration and shows the answer
- [done: both] 10.1c: opening the fold shows thinking and tool calls as rows
- [done: Orca only] 10.2: a Harness Request takes the place of the message box, with the Harness's answers
- [done: no decision to compare] 10.3: not decided: Stop while a Harness Request is open
- [done: neither, solved differently] 10.4: rewound items stay in place, dimmed and labelled
- [done: Orca only] 10.5a: card under the answer lists changed files
- [done: T3 Code only] 10.5b: it opens their diffs in a panel on the right
- [done: Orca only] 10.5c: sidebar with Projects and their Sessions underneath
- [done: both] 10.5d: sidebar mark for working, waiting for the user, finished and unread
- [done: Orca only] 10.5e: todo list docked above the message box
- [done: both] 10.5f: message box carries the Harness Options Model, thinking level, permission mode
- [done: both] 10.5g: a "Latest" button when scrolled away from the end
- [done: no decision to compare] 10.6: variants B and C seen and not chosen
- [done: no decision to compare] 10.7: Daniel tried the prototype on the Pixel 6; smoothness check left to issue 14
- [done: no decision to compare] 10.8: the prototype gets no fixes; blank moments to be fixed in the real interfaces
