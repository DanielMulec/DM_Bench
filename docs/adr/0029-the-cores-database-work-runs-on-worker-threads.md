# The Core's database work runs on worker threads

The Core's database is written by one writer on a worker thread, and marked reads run on reader threads, so the thread that answers Clients does not wait for disk. We chose this because both apps run their conversations' database this way: T3 Code runs every write on one worker thread and marked reads on up to four reader threads so "A slow disk then delays writes instead of freezing every client" (`references/t3code/packages/shared/src/nodeSqliteClient.ts:1103-1140,1159-1164`, `references/t3code/apps/server/src/persistence/Sqlite.ts:192-194`), and Orca runs one writer worker and four readers ("The runtime owns workers, never a writable connection": `references/orca/src/main/native-chat/agent-session-journal/journal-sql-owner-worker.ts:61-63`, `references/orca/src/main/native-chat/agent-session-journal/journal-sql-reader-requests.ts:25`, `references/orca/src/main/native-chat/agent-session-journal/journal-sql-reader-spawn.ts:14-34`, `references/orca/src/main/native-chat/agent-session-journal/database/journal-sql-database.ts:25`; all read, not run).

## Considered Options

- **Effect's published `@effect/sql-sqlite-node` client**: Daniel approved it on 25 December 2026 (unrecorded round) and dropped it. It holds one connection and "Waiting blocks the Node.js event loop" (`references/snapshots/2026-12-25/host-data-node-sqlite/effect-sql-sqlite-node-4.2.0/src/SqliteClient.ts:113-134`, read), so every query would run on the thread that answers Clients; it follows neither app.
- **Starting with `@effect/sql-sqlite-node` and moving to workers when pauses are measured**: reviewer suggestion of 25 December 2026 (`references/snapshots/2026-12-25/host-data-design-review/report.md`, part 2); not put to Daniel as its own option.

## Consequences

- DM Bench writes its own `SqlClient` adapter behind Effect's SQL interface, as T3 Code did (`references/t3code/packages/shared/src/nodeSqliteClient.ts`), and all Core and Module database access goes through it (ADR 0032).
- Until the threads are built, the database runs on one connection on the Host's own thread behind that same adapter, so moving to workers changes zero callers. Daniel decided on 26 December 2026 that Spec 7 builds the threads only if a pause is measured (`docs/departures.md`, D-44; [issue #11](https://github.com/DanielMulec/DM_Bench/issues/11)). If none is measured, the one connection stays, and this ADR is the design for the day a pause is.
- Reader count and whether WAL checkpointing gets its own thread (as in both apps) are left to the spec that builds the threads.
- Worker threads keep the Client-serving thread free; writes still wait for disk on the writer (reviewer's inference).
