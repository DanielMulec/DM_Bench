# Claude Code runs on its own system prompt, which a conversation takes at its first request

The Claude Code Harness Adapter starts every chat with the Agent SDK's option that selects Claude Code's own system prompt, and appends nothing. We chose this because Claude Code is to behave in DM Bench as it does in the user's terminal, and both apps start it on that prompt: Orca alone (`references/orca/src/main/claude/structured/launch/claude-structured-launch-resolution.ts:69-70`), T3 Code with text of its own appended (`references/t3code/apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:3086-3088`; both read, not run). Daniel chose Orca's way on 1 January 2027, with room for T3 Code's later. A Harness Conversation's prompt is fixed at its first request: Claude Code records it there and sends the record again at every later request and resume, whatever the later start names, until the conversation is compacted.

## Considered Options

- **No system prompt named**, as DM Bench did from its first Turn until this decision: dropped. The Agent SDK then sends one sentence that names it and a note on web search, and none of Claude Code's own instructions. Neither app does it, and no record had decided it.
- **Text of DM Bench's own appended**, as T3 Code does: later, in [DM Bench's own instructions appended to Claude Code's system prompt](https://github.com/DanielMulec/DM_Bench/issues/114). One place in the Harness Adapter builds the option from the preset and a list of texts, and that list is empty now.
- **Switching the recording off** (`snapshot: false`), so that older conversations get the prompt at once: not taken. Neither app sets it, and the Agent SDK's description warns that a prompt that changes inside a conversation costs the prompt cache and the Model's earlier reasoning.
- **Leaving out the prompt's dynamic parts** (`excludeDynamicSections`): not taken. Neither app sets it, and the working folder and the place of the memory would then stand in a message instead of the prompt.

## Consequences

- A Harness Conversation begun before this decision keeps its old prompt, and DM Bench does nothing about it. It gets Claude Code's own once it is compacted, or when its Session gets a new Harness Conversation.
- Any later change of what DM Bench appends reaches a running conversation in the same way: not before it is compacted.
- The title call is no chat and keeps its own instruction as its whole system prompt.

## What was observed

All on 1 January 2027 with Claude Code 2.1.358 and Agent SDK 0.3.357. The prompts were read from the record of each request that Claude Code keeps in the conversation's file. The sizes are in characters and hold for their setup only.

- **Through DM Bench**, signed in, on Haiku, with Daniel's own settings loaded, a throwaway Data Folder and Project Trust off (`pnpm --filter @dm-bench/harness-claude-code run live-check:system-prompt`, run twice with the same result):
  - A conversation begun without the option sent 62 + 423, and the same when it was resumed with the preset.
  - A new Session sent 62 + 2,025 + 9,225, and the same when it was resumed.
  - The older conversation, resumed with the preset and compacted with Claude Code's own `/compact`, sent at its next request exactly the new Session's prompt, and the same when it was resumed once more.
- **Through the Agent SDK alone**, signed in, on Haiku, with none of Daniel's settings loaded: 62 + 423 without the option and 62 + 2,025 + 9,210 with the preset; the first conversation resumed with the preset sent what it had sent before.
- **Against a local stand-in for Anthropic's endpoint**, under a throwaway `CLAUDE_CONFIG_DIR`: a conversation begun with the preset and resumed without it kept the preset's prompt, and one begun with an appended text kept that text when it was resumed with another and with none.
- **Not run:** a compaction that Claude Code starts by itself. The Agent SDK's description of the option makes no difference between the two.
