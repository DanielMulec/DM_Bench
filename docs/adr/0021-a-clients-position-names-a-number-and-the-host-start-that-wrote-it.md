# A Client's position names a number and the Host start that wrote it

A Client catches up on a Session by a position: the number of the last change it holds, together with the start of the Host in which that change was written. Each entry of a Session's list of changes (ADR 0020) records the Host start that wrote it, and the Host accepts a position only when it still holds that number as written in that start; anything else gets a fresh newest part (ADR 0019). We chose this so that a restored backup, which hands out the same numbers again, is not taken for the history a Client holds, and so that a Client carries on after an ordinary restart of the Host. The rule is T3 Code's: its position is a number with an id that is new at every start, and "one from a run this database never recorded belongs to a history a restore dropped" (`references/t3code/apps/server/src/persistence/OrchestrationEventStore.ts:438-446`, read, not run). The check is DM Bench's own, found in neither app. That it catches a restored backup is our reasoning and was neither built nor run.

## Considered Options

- **T3 Code's check as it is**: each start records the highest number of the whole database, and a position from an earlier start is good up to the number at which the next start began (`references/t3code/apps/server/src/persistence/OrchestrationEventStore.ts:459`, `:1021`, read, not run). It needs one number series for the whole database, and DM Bench numbers each Session by itself (ADR 0020).
- **An id per Session that survives restarts**, as Orca has it (`references/orca/src/main/native-chat/agent-session-journal/database/journal-sql-database.ts:232-240`, read, not run): rejected. After a restored backup Orca resets a Client that is ahead of the restored data (`references/orca/src/main/native-chat/agent-session-journal/replay/journal-cursor.ts:44-45`, read, not run). Once the restored Session has grown past the Client's number, the scout and a reviewer found nothing that tells the two histories apart (their inference, not run). What a Client sees of Orca's id also changes when a rewind or a replacement moves the Session's context boundary (`references/orca/src/main/native-chat/agent-session-journal/context-epochs/journal-context-epoch.ts:5-11`, read, not run), which does not arise in DM Bench, where nothing is removed from a Session Record (ADR 0004).

## Consequences

- The Host hands a position out with what it sends, and a Client returns it unchanged.
- A position that names no Host start is refused. T3 Code accepts one for its older Clients (`references/t3code/apps/server/src/persistence/OrchestrationEventStore.ts:1021`, read, not run).
- A deleted Session's id is never used again, so a position cannot meet another Session under the same id.
