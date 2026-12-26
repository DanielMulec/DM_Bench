# Each Module keeps its data in a folder of its own, and the Core's database holds no table of a Module

A Module that keeps data on the Host gets a folder of its own under the Data Folder, named by the Module. A Module that needs a database gets a database file in that folder with a list of migrations of its own, run through the same part of the Core that runs the Core's database (ADR 0029), and the Core's database holds no table of a Module. This is the form for ADR 0010's rule that each Module's data is its own. The design is DM Bench's own, because neither T3 Code nor Orca has a rule that keeps one built-in feature's code away from another's data (both scouts searched for one). The nearest things are in Orca: several built-in features have a database file of their own (`references/orca/src/main/bots/bot-work-store.ts:1-3`, `references/orca/src/main/runtime/orchestration/db/orchestration-db-file.ts:5-8`), and a plugin's storage is a folder of its own (`references/orca/src/main/plugins/storage/plugin-storage-store.ts:12-19`; all read, not run). We chose a file because the Core then hands a Module a connection to its own file only, so in ordinary use a Module cannot reach the Core's tables or another Module's, and because switching a Module off leaves its folder and removing its data is removing its folder.

## Considered Options

- **Tables in the Core's database under the Module's name**, in one list of migrations, as T3 Code keeps its built-in features (`references/t3code/apps/server/src/persistence/Migrations/110_Workflows.ts:4-20`, read, not run): not taken. A change in the Core and a change in a Module's data could then be saved in one step, and there would be one file to copy. But every holder of the connection reaches every table, T3 Code's features do read each other's tables (`references/t3code/apps/server/src/usage/CodexUsageHistory.ts:67-75`, read, not run), and a Module's migrations would wait on the Core's list.

## Consequences

- A change in the Core and a change in a Module's data are never saved in one step. A Module learns of a change in the Core after the Core has saved it and has to cope with having missed one after a crash.
- The folder does not stop code inside the Host from opening another file on purpose. That is checked by the import rules of ADR 0010.
- Neither of vertical slice 1's two Modules, the session view and the Claude Code Harness Adapter, keeps data on the Host as far as the decisions so far show (the session's inference), so vertical slice 1 gets the rule and builds no Module folder.
