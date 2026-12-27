# The Core keeps its data in SQLite through Node's built-in SQLite

The Core's data is in SQLite, opened through Node's built-in `node:sqlite`. We chose this because T3 Code and Orca both store their conversations and receipts in SQLite through `node:sqlite` (`references/t3code/packages/shared/src/nodeSqliteClient.ts:1`, `references/orca/src/main/sqlite/sync-database-runtime.ts:16-21`, `references/orca/src/main/native-chat/agent-session-journal/database/journal-domain-schema-001.ts:41-51`; read, not run), and neither needs a native add-on for it.

## Considered Options

None of these was put to Daniel as an option of its own; the question put to him was what both apps do.

- **Plain files**: a store of plain files would not save a Receipt, a change and the work owed together or not at all without more work, which ADR 0024 needs (the inference of the session of [How the Host accepts a request and survives a crash in the middle](https://github.com/DanielMulec/DM_Bench/issues/24)).
- **A SQLite library that is a native add-on**: a native add-on has to be compiled again for Electron (source S11 of `docs/research/stack-options.md` on the branch `research/stack-options`, not re-checked), and neither app uses one for this.

## Consequences

- Node marks `node:sqlite` a release candidate from version 24.15.0 on (`references/snapshots/2026-12-25/host-data-node-sqlite/node-v24-sqlite.md:7-18`, read). The Electron chosen for DM Bench contains Node 24.24.0 (from the resolution of [The technology stack](https://github.com/DanielMulec/DM_Bench/issues/8), not re-checked).
- That the Core has one database file, its mode and its settings for safety, the check of the data's format and what is saved in one step are points 3, 5, 6 and 10 of the resolution of [Where the Host keeps its data](https://github.com/DanielMulec/DM_Bench/issues/20).
- On which threads the database work runs is ADR 0029.
- A Module other than a Harness Adapter keeps its tables in this database: ADR 0032.
