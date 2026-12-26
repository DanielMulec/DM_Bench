# The Host saves a Client Request with the work it still owes, and acts afterwards

When the Host accepts a Client Request, it saves the Receipt, the change and a list of the work it still owes, such as starting a Turn, delivering an answer to a Harness Request or generating a title, in one step: either all of it is saved or none. A worker carries the list out afterwards, in order within a Session. The Host's answer to the Client therefore means "DM Bench has saved this", never "the Harness has it". Each kind of work on the list is one of two: lost with the Harness process it was meant for, and cancelled at the Host's next start, or safe to repeat, and taken up again. We chose this because T3 Code works this way (`references/t3code/apps/server/src/orchestration-v2/EventSink.ts:1201-1306`, `references/t3code/apps/server/src/orchestration-v2/EffectOutbox.ts:152-174`, `:771-794`; read, not run), and its note says what the answer means: "A command acknowledgement therefore means intent committed, not that provider, checkpoint, or follow-up work finished" (`references/t3code/docs/internals/01_architecture.md:39-42`).

## Considered Options

- **No list: what is owed is read from the saved state, feature by feature**, as Orca does: "Accept sends separately, then derive each delivery step from journal/child state" (`references/orca/src/main/native-chat/agent-session-wire/delivery/structured-agent-session-delivery-loop.ts:2`, read, not run). Not taken. Orca also saves an accepted message before it acts; what it does not have is the one list with the rule for a crash written beside each kind of work. The session's own reason for the list, which was not put to Daniel: Modules and later features add kinds of owed work, and one list gives one place for the rule.

## Consequences

- The one step needs a store that saves several things together or none of them. Which store that is, is decided in [Where the Host keeps its data](https://github.com/DanielMulec/DM_Bench/issues/20).
- A piece of work that is safe to repeat and fails is tried again. T3 Code tries five times in total (`references/t3code/apps/server/src/orchestration-v2/EffectWorker.ts:861`, read, not run); DM Bench's number is set in the spec.
- Handing a message to a Harness follows a stricter rule than the rest of the list: ADR 0025.
