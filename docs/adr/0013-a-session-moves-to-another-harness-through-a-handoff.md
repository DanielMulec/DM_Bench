# A Session moves to another Harness through a Handoff

When a Session switches to a Harness that has no Harness Conversation of that Session to resume, the Harness starts a fresh one and receives a Handoff: an account of the Session so far, written as text from the Session Record (ADR 0004) and stored in it as sent. Handoffs are built with the second Harness, so vertical slice 1 has none. We chose text because it depends on no Harness's own storage format. T3 Code and Orca both hand over text from their own record, and T3 Code gives only Codex its history directly (read in their code, not run; the sources are in the resolution of [Who owns the session record](https://github.com/DanielMulec/DM_Bench/issues/6)).

## Considered Options

- **A translation layer between the Harnesses' files**, as the vision guessed: rejected. Neither T3 Code nor Orca translates (read, not run), and a translator would have to write Claude Code's file format, which Anthropic calls internal and changing between versions.

## Consequences

- A Harness Conversation started from a Handoff holds only what the Handoff says. The earlier Harness's thinking and exact tool state do not carry over.
- Switching back to a Harness whose earlier Harness Conversation of that Session can still be resumed continues that one, and DM Bench sends it only the part of the Session it missed. That is not a Handoff, which goes to a newly started Harness Conversation. Which earlier Harness Conversations a Session keeps is point 7 of that resolution. What the Session Record keeps to work out what an earlier Harness Conversation still holds is point 9 of the resolution of [What identifies a Session Item and what catching up may change](https://github.com/DanielMulec/DM_Bench/issues/25); the rule for switching back after a rewind is decided when the second Harness is built.
- Once Handoffs exist, a Session whose Harness Conversation is gone continues the same way as on a first switch: a fresh Harness Conversation with a Handoff. Until then DM Bench says that the Harness Conversation is gone and points to a new Session, as Daniel decided on 25 December 2026 (the Question of [What the first vertical slice contains and how it is cut into thin steps](https://github.com/DanielMulec/DM_Bench/issues/11)).
- How much a Handoff contains, and whether Codex and Pi get history directly, is decided when the second Harness is built.
