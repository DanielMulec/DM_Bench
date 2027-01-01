# The Core keeps its data in SQLite through Node's built-in SQLite

The Core stores its data in SQLite through Node's built-in `node:sqlite`. Both T3 Code and Orca use SQLite via `node:sqlite` for conversations and receipts, giving atomic multi-table writes with no native add-on to rebuild for Electron.

## Considered Options

- **Plain files**: rejected because they cannot atomically commit a Receipt, a state change, and owed work together (ADR 0024).
- **A native SQLite add-on**: rejected because native add-ons must be recompiled for Electron, and neither app uses one.

## Consequences

- Node marks `node:sqlite` a release candidate in Node 24; Electron upgrades must track it.
- Threading for this database is ADR 0029, and non-adapter Modules share it (ADR 0032).
