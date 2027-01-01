# Claude Code runs on its own system prompt, which a conversation takes at its first request

The Claude Code Harness Adapter selects the Agent SDK's `claude_code` system-prompt preset and appends nothing, matching Orca so Claude Code behaves in DM Bench as it does in the user's terminal. Claude Code records the prompt into the Harness Conversation on its first request and replays it across every later request and resume until compaction.

## Considered Options

- **No `systemPrompt` option** (DM Bench's original behavior): dropped because the SDK then sends only a minimal sentence and omits Claude Code's own instructions.
- **Appending DM Bench text** (T3 Code): deferred to issue #114; the adapter already builds the option from the preset plus an append list.
- **`snapshot: false`**: rejected because changing a conversation's prompt mid-stream breaks prompt caching and earlier reasoning.
- **`excludeDynamicSections`**: rejected because it moves working-folder and memory context out of the system prompt into a message.

## Consequences

- Conversations begun before this decision—and running conversations after any future append change—keep their prior prompt until compacted or replaced with a new Harness Conversation.
- The title call is not a chat and keeps its own instruction as its full system prompt.
