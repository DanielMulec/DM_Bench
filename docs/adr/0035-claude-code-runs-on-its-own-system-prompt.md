# Claude Code runs on its own system prompt, which a conversation takes at its first request

The Claude Code Harness Adapter starts every chat with the Agent SDK's option that selects Claude Code's own system prompt, and appends nothing. We chose this because Claude Code is to behave in DM Bench as it does in the user's terminal, and both apps start it on that prompt: Orca alone, T3 Code with text of its own appended (`references/orca/src/main/claude/structured/launch/claude-structured-launch-resolution.ts:69-70`, `references/t3code/apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:3086-3088`, read, not run). Daniel chose Orca's way on 1 January 2027, with room for T3 Code's later. A Harness Conversation's prompt is fixed at its first request: Claude Code records it there and sends the record again at every later request and resume, whatever the later start names, until the conversation is compacted.

## Considered Options

- **No system prompt named**, as DM Bench did from its first Turn until this decision: dropped. The Agent SDK then sends one sentence that names it and a note on web search, and none of Claude Code's own instructions. Neither app does it, and no record had decided it.
- **Text of DM Bench's own appended**, as T3 Code does: later, in [issue #114](https://github.com/DanielMulec/DM_Bench/issues/114). One place in the Harness Adapter builds the option from the preset and a list of texts, and that list is empty now.
- **Switching the recording off** (`snapshot: false`), so older conversations get the prompt at once: not taken. Neither app sets it, and the Agent SDK warns that a prompt that changes inside a conversation costs the prompt cache and the Model's earlier reasoning.
- **Leaving out the prompt's dynamic parts** (`excludeDynamicSections`): not taken. Neither app sets it, and the working folder and memory location would then stand in a message instead of the prompt.

## Consequences

- A Harness Conversation begun before this decision keeps its old prompt, and DM Bench does nothing about it. It gets Claude Code's own once compacted, or when its Session gets a new Harness Conversation.
- Any later change of what DM Bench appends reaches a running conversation in the same way: not before it is compacted.
- The title call is no chat and keeps its own instruction as its whole system prompt.
- The observations behind this (1 January 2027, Claude Code 2.1.358, Agent SDK 0.3.357; DM Bench check via `pnpm --filter @dm-bench/harness-claude-code run live-check:system-prompt`) were read from request records in the conversation's file: without the option a conversation sent 62 + 423 characters, with the preset a new one sent 62 + 2,025 + 9,225; the recorded prompt (preset or appended text) persisted across resumes, and the old conversation took the preset only at compaction. A compaction Claude Code starts by itself was not run. Probe files are in `references/snapshots/2027-01-01/d01-system-prompt/`, with live-check logs in `references/snapshots/2027-01-01/ticket-116-system-prompt/`.
