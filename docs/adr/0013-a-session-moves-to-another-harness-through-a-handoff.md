# A Session moves to another Harness through a Handoff

When a Session switches to a Harness it has not used before, that Harness starts a fresh Harness Conversation and receives a Handoff: an account of the Session so far, written as text from the Session Record (ADR 0004) and stored in it as sent. We chose text because it depends on no Harness's own storage format. T3 Code and Orca both hand over text from their own record, and T3 Code gives only Codex its history directly (read in their code, not run; the sources are in the resolution of [Who owns the session record](https://github.com/DanielMulec/DM_Bench/issues/6)).

## Considered Options

- **A translation layer between the Harnesses' files**, as the vision guessed: rejected. Neither T3 Code nor Orca translates (read, not run), and a translator would have to write Claude Code's file format, which Anthropic calls internal and changing between versions.

## Consequences

- A Harness that gets a Handoff learns only what the Handoff says. The earlier Harness's thinking and exact tool state do not carry over.
- Switching back to a Harness the Session has used continues its earlier Harness Conversation and hands over only the part it missed. Which earlier Harness Conversations a Session keeps is point 7 of that resolution.
- Once Handoffs exist, a Session whose Harness Conversation is gone continues through one. What slice 1 does in that case is asked on [What the first slice contains and how it is cut into thin steps](https://github.com/DanielMulec/DM_Bench/issues/11).
- How much a Handoff contains, and whether Codex and Pi get history directly, is decided when the second Harness is built.
