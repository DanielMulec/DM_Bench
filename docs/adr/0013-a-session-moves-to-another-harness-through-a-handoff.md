# A Session moves to another Harness through a Handoff

When a Session switches to a Harness without a resumable Harness Conversation, the new Harness starts fresh with a text Handoff generated from the Session Record and saved in it as sent. We chose plain text over translating native conversation files because vendor formats are internal, harness-specific and unstable across versions. Both T3 Code and Orca hand over text from their own records (T3 Code additionally passes history directly to Codex only).

## Considered Options

- **Translate between Harnesses' native files**: suggested in the vision, rejected because it requires writing undocumented internal formats such as Claude Code's.

## Consequences

- A Harness Conversation started from a Handoff loses the earlier Harness's thinking and exact tool state.
- Switching back to a Harness whose earlier conversation still exists resumes that conversation with only the missed delta rather than a Handoff.
