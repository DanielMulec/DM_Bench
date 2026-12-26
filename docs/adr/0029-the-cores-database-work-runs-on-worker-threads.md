# The Core's database work runs on worker threads

The Core's database is written by one writer on a worker thread, and reads marked as such run on reader threads, so that the thread that answers the Clients does not wait for the disk. We chose this because T3 Code and Orca both run their conversations' database this way. T3 Code runs every write on one worker thread and marked reads on up to four reader threads (`references/t3code/packages/shared/src/nodeSqliteClient.ts:1103-1140`, `:1159-1164`), with the reason "A slow disk then delays writes instead of freezing every client." (`references/t3code/apps/server/src/persistence/Sqlite.ts:192-194`). Orca's chat record has one writer on a worker thread and four readers, which its desktop app runs in a separate process: "The runtime owns workers, never a writable connection" (`references/orca/src/main/native-chat/agent-session-journal/journal-sql-owner-worker.ts:61-63`, `references/orca/src/main/native-chat/agent-session-journal/journal-sql-reader-requests.ts:25`, `references/orca/src/main/native-chat/agent-session-journal/journal-sql-reader-spawn.ts:14-34`, the last a reviewer's citation, `references/orca/src/main/native-chat/agent-session-journal/database/journal-sql-database.ts:25`). All read, not run.

## Considered Options

- **Effect's published SQLite client for Node**: Daniel said yes to it on 25 December 2026, in a round that was not recorded, and it is dropped. It has one connection, and "Waiting blocks the Node.js event loop" (`references/snapshots/2026-12-25/host-data-node-sqlite/effect-sql-sqlite-node-4.2.0/src/SqliteClient.ts:113-134`, read), so every query would run on the thread that answers the Clients. It follows neither app, and it is less to build.
- **Starting with that client and moving to workers when pauses are measured**: a reviewer's suggestion of 25 December 2026 (`references/snapshots/2026-12-25/host-data-design-review/report.md`, part 2). It was not put to Daniel as an option of its own; the proposal he agreed to was what both apps do.

## Consequences

- DM Bench writes the part that does this itself, behind Effect's interface for SQL, as T3 Code did (`references/t3code/packages/shared/src/nodeSqliteClient.ts`), and all access to the Core's database goes through it.
- The number of reader threads, and whether moving the write-ahead log into the database file gets a thread of its own as in both apps, are left to the spec of the vertical slice that builds the threads.
- Until then the Core's database runs on one connection on the Host's own thread, behind the same part of DM Bench, so that no caller changes when the threads come. Daniel decided on 26 December 2026 that the threads are built in vertical slice 7 of Milestone 1, with the long Sessions, if a pause is measured (the resolution of [What the first vertical slice contains and how it is cut into thin steps](https://github.com/DanielMulec/DM_Bench/issues/11)).
- It keeps the thread that answers the Clients free. It does not make every answer quick: a write still waits for the disk on the writer (a reviewer's inference).
- A Module's database file is run through the same part (ADR 0030).
