# The Host saves a Client Request with the work it still owes, and acts afterwards

When the Host accepts a Client Request, it saves the Receipt, the change and a list of the work it still owes, such as starting a Turn, delivering an answer to a Harness Request or generating a title, in one step: either all of it is saved or none. A worker carries the list out afterwards. The Host's answer to the Client therefore means "DM Bench has saved this", never "the Harness has it". Each kind of work on the list is one of two: lost with the Harness process it was meant for, and cancelled at the Host's next start, or safe to repeat, and taken up again. We chose this because T3 Code works this way (`references/t3code/apps/server/src/orchestration-v2/EventSink.ts:1201-1306`, `references/t3code/apps/server/src/orchestration-v2/EffectOutbox.ts:152-174,771-794`, read, not run), and its note says what the answer means: "A command acknowledgement therefore means intent committed, not that provider, checkpoint, or follow-up work finished" (`references/t3code/docs/internals/01_architecture.md:39-42`).

## Considered Options

- **No list: what is owed is read from the saved state, feature by feature**, as Orca does: "Accept sends separately, then derive each delivery step from journal/child state" (`references/orca/src/main/native-chat/agent-session-wire/delivery/structured-agent-session-delivery-loop.ts:2`, read, not run). Not taken. Orca also saves an accepted message before acting; what it lacks is one list with the crash rule written beside each kind of work, as Modules and later features add kinds.

## Consequences

- The one step needs a store that saves several things together or none of them: the Core's SQLite database (ADR 0028).
- The order, retries and backoff, restart handling, what counts as a failure, the Continuation rule and Git cleanup are operational rules kept in the spec, code and tests. Handing a message to a Harness follows a stricter rule than the rest of the list: ADR 0025.
- An answer saved after a restart is saved as a message of the user's with the question and its answer, and owes that message's hand-over (ADR 0025); no Harness process waits for an answer from before the restart.
