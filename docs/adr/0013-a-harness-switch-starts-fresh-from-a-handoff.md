# A harness switch starts a fresh Harness Conversation from a Handoff

When a Session switches harness, the new harness starts a fresh Harness Conversation and receives a Handoff: an account of the Session so far, written as text from the Session Record (ADR 0004) and stored in it as sent. We chose text because no harness can read another's files, while every harness takes text as a message. T3 Code and Orca both hand over text from their own record.

## Considered Options

- **A translation layer between the harnesses' files**, as the vision guessed: rejected. Neither T3 Code nor Orca translates, and a translator would have to write Claude Code's file format, which Anthropic calls internal and changing between versions.

## Consequences

- The new harness learns only what the Handoff says. The earlier harness's thinking and exact tool state do not carry over.
- A Session keeps every Harness Conversation it has used, so switching back continues the earlier one and hands over only the part it missed. Dropping to "keep only the current one" later needs no change to stored data; the other direction would.
- A Session whose Harness Conversation is gone continues the same way, through a Handoff.
- How much a Handoff contains, and whether Codex and Pi get history directly, is decided when the second harness is built.
