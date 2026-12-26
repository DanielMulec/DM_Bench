# The Host keeps a short list of changes per Session beside the Session Items

The Session Items are the record. Beside them the Host keeps, for each Session and for about a day, a list of changes whose entries only name what changed, and it numbers the changes of each Session without gaps. A Client that is a little behind is sent the named things as they are now; one that is further behind, or behind what the list still holds, gets a fresh newest part (ADR 0019). We chose this because T3 Code and Orca both keep the current rows as the record and a list of changes for about a day (`references/t3code/apps/server/src/orchestration-v2/ProjectionMaintenance.ts:71`, `references/orca/src/main/native-chat/agent-session-journal/journal-sql-event-tail.ts:6-7`; read, not run), and we took Orca's form of it, "identities only; readers load current rows for bodies" (`references/orca/src/main/native-chat/agent-session-journal/journal-domain-schema.ts:6`, read, not run), because it fits a number per Session and stores a Session Record once.

## Considered Options

- **A log whose entries hold the changed content, numbered once for the whole database**, as T3 Code keeps it (`references/t3code/apps/server/src/persistence/Migrations/001_OrchestrationEvents.ts:9`, `:20`, read, not run): not taken. The number per Session was decided in [The split between host and remote](https://github.com/DanielMulec/DM_Bench/issues/7) (point 7), and with content in the entries a Session Item's text would be stored in the record and again in the list.
- **No list, with catching up answered from the Session Items alone**: proposed in [Where the Host keeps its data](https://github.com/DanielMulec/DM_Bench/issues/20) and not decided there. It follows neither app, and the reviewer of that proposal named four cases it leaves open (`docs/research/whole-architecture-review.md` on the branch `research/whole-architecture-review`, the report on where the Host keeps its data, part 5).

## Consequences

- An entry names Session Items and whatever else a Client is sent of a Session, such as the messages waiting to be sent.
- Both apps stop sending changes early and send a fresh copy: T3 Code above 128 changes or 1 MiB (`references/t3code/apps/server/src/orchestration-v2/ThreadStream.ts:31-33`), Orca above 200 changes (`references/orca/src/main/native-chat/agent-session-journal/journal-domain-history-after.ts:59-60`; both read, not run). DM Bench's limit is set in the spec.
- An entry missing from the range a Client asks for makes the Host send a fresh newest part, as in Orca (`references/orca/src/main/native-chat/agent-session-journal/journal-domain-history-after.ts:156-160`, read, not run).
- Every change of a Session that reaches a Client carries a number, and a Client ignores a change at or below the number it holds.
