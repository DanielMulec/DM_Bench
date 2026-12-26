# The Core's database work runs on worker threads, behind a SQL client of DM Bench's own

All access to the Core's database goes through one part of DM Bench's own, written behind Effect's interface for SQL: one writer on a worker thread, and reads marked as such on reader threads. We chose this so that the thread that answers the Clients does not wait for the disk, and because T3 Code and Orca both built it for their conversations. T3 Code runs every write on one worker thread and marked reads on up to four reader threads (`references/t3code/packages/shared/src/nodeSqliteClient.ts:1103-1140`, `:1159-1164`), with the reason "A slow disk then delays writes instead of freezing every client." (`references/t3code/apps/server/src/persistence/Sqlite.ts:192-194`). Orca's chat record has one writer on a worker thread and four readers: "The runtime owns workers, never a writable connection" (`references/orca/src/main/native-chat/agent-session-journal/journal-sql-owner-worker.ts:61-63`, `references/orca/src/main/native-chat/agent-session-journal/journal-sql-reader-requests.ts:25`, `references/orca/src/main/native-chat/agent-session-journal/database/journal-sql-database.ts:25`). All read, not run.

## Considered Options

- **Effect's published SQLite client for Node**: Daniel said yes to it on 25 December 2026, in a round that was not recorded, and it is dropped. It has one connection, and "Waiting blocks the Node.js event loop" (`references/snapshots/2026-12-25/host-data-node-sqlite/effect-sql-sqlite-node-4.2.0/src/SqliteClient.ts:113-134`, read), so every query would run on the thread that answers the Clients. It follows neither app. It is less to build. ADR 0022 adds to the load: streamed text is saved in short steps.
- **Starting with that client and moving to workers when pauses are measured**: a reviewer's suggestion of 25 December 2026 (`references/snapshots/2026-12-25/host-data-design-review/report.md`, part 2). Not taken, because both apps run the workers.

## Consequences

- No other code opens the Core's database itself.
- The number of reader threads, and whether moving the write-ahead log into the database file gets a thread of its own as in both apps, are left to the spec in [What the first vertical slice contains and how it is cut into thin steps](https://github.com/DanielMulec/DM_Bench/issues/11).
- It keeps the thread that answers the Clients free. It does not make every answer quick: a write still waits for the disk on the writer (a reviewer's inference).
- A Module's database file is run through the same part (ADR 0030).
