# A Session moves to another Harness through a Handoff

When a Session switches to a Harness that has no Harness Conversation of that Session to resume, the Harness starts a fresh one and receives a Handoff: an account of the Session so far, written as text from the Session Record (ADR 0004) and stored in it as sent. Handoffs are built with the second Harness. We chose text because it depends on no Harness's own storage format. T3 Code and Orca both hand over text from their own record, and T3 Code gives only Codex its history directly (read in their code, not run; sources in [issue #6](https://github.com/DanielMulec/DM_Bench/issues/6)).

## Considered Options

- **A translation layer between the Harnesses' files**, as the vision guessed: rejected. Neither T3 Code nor Orca translates (read, not run), and a translator would have to write Claude Code's file format, which Anthropic calls internal and changing between versions.

## Consequences

- A Harness Conversation started from a Handoff holds only what the Handoff says. The earlier Harness's thinking and exact tool state do not carry over.
- Switching back to a Harness whose earlier Harness Conversation of that Session can still be resumed continues that one, and DM Bench sends it only the part of the Session it missed. That is not a Handoff, which goes to a newly started Harness Conversation. Which earlier conversations a Session keeps is point 7 of [issue #6](https://github.com/DanielMulec/DM_Bench/issues/6); what the Session Record keeps to know their content is point 9 of [issue #25](https://github.com/DanielMulec/DM_Bench/issues/25); switching back after a rewind is decided when the second Harness is built.
- A Session whose Harness Conversation is gone continues with a fresh Harness Conversation and a Handoff once Handoffs exist. Until then DM Bench says the Harness Conversation is gone and points to a new Session (Daniel, 25 December 2026; [issue #11](https://github.com/DanielMulec/DM_Bench/issues/11)).
- How much a Handoff contains, and whether Codex and Pi get history directly, is decided when the second Harness is built.
