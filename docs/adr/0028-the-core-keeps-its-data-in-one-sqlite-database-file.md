# The Core keeps its data in one SQLite database file, through Node's built-in SQLite

The Core's data is one SQLite database file in the Data Folder, opened through Node's built-in `node:sqlite` in write-ahead mode: the Projects, the Sessions, the Session Items, the Lists of Changes, the Receipts, the work the Host still owes, the Queued Messages and the Pairing records. We chose this because T3 Code and Orca both store their conversations and receipts in SQLite through `node:sqlite` in write-ahead mode (`references/t3code/packages/shared/src/nodeSqliteClient.ts:1`, `references/t3code/apps/server/src/persistence/Sqlite.ts:126`, `references/orca/src/main/native-chat/agent-session-journal/database/journal-domain-database.ts:159`; read, not run), and because ADR 0024 needs a store that saves several things together or none of them. The single file is T3 Code's arrangement.

## Considered Options

- **Several database files for the Core's own data**, as Orca has: one for settings and projects, one for the chat record, one for the messages between agents (`references/orca/src/shared/orca-profiles/profile-state-storage-paths.ts:3-14`, `references/orca/src/main/native-chat/agent-session-journal/database/journal-host-database.ts:23-24`, a reviewer's citations, read, not run). Not taken. The session's reason, which was not put to Daniel: a change that touches a Session and a Project could then not be saved in one step.
- **Plain files**: not taken. A store of plain files would not save a Receipt, a change and the work owed together or not at all without more work (the inference of the session of [How the Host accepts a request and survives a crash in the middle](https://github.com/DanielMulec/DM_Bench/issues/24)).
- **A SQLite library that is a native add-on**: not taken. A native add-on has to be compiled again for Electron (source S11 of `docs/research/stack-options.md` on the branch `research/stack-options`, not re-checked), and neither app uses one for this.

## Consequences

- Node marks `node:sqlite` a release candidate from version 24.15.0 on (`references/snapshots/2026-12-25/host-data-node-sqlite/node-v24-sqlite.md:7-18`, read). The Electron chosen for DM Bench contains Node 24.24.0 (from the resolution of [The technology stack](https://github.com/DanielMulec/DM_Bench/issues/8), not re-checked).
- On which threads the database work runs is ADR 0029.
- A Module's data is not in this file: ADR 0030.
- The settings for safety, the check of the data's format and what is saved in one step are points 5, 6 and 10 of the resolution of [Where the Host keeps its data](https://github.com/DanielMulec/DM_Bench/issues/20).
