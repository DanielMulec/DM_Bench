# A Module's tables live in the Core's database

A Module other than a Harness Adapter that keeps data on the Host keeps it in tables of the Core's one SQLite database (ADR 0028), named under the Module. Daniel decided this on 27 December 2026 in [Modules use each other through their entry points, and a fault is caught where it shows](https://github.com/DanielMulec/DM_Bench/issues/64). We chose it because a change in a Module's data and a change in the Core's data can then be saved in one step, and no second database file has to be kept in step with the first. T3 Code keeps its built-in features this way, in one database with one list of migrations (`references/t3code/apps/server/src/persistence/Migrations/110_Workflows.ts:4-20`). Every citation in this ADR is carried over from ADR 0030, which this ADR replaces; they were read for ADR 0030, not run, and not opened again.

## Considered Options

- **A folder of its own for each Module under the Data Folder, with a database file and a list of migrations of its own, and no table of a Module in the Core's database**: we did this from 26 December 2026 (ADR 0030), and dropped it, because a change in the Core and a change in a Module's data could then never be saved in one step, so a Module had to cope with having missed a change after a crash. It was the form of ADR 0010's rule that Modules never use each other, and that rule went with ADR 0031. What it would have given is given up: the Core would have handed a Module a connection to its own file only, and removing a Module's data would have been removing its folder. Orca has several built-in features with a database file of their own (`references/orca/src/main/bots/bot-work-store.ts:1-3`, `references/orca/src/main/runtime/orchestration/db/orchestration-db-file.ts:5-8`).

## Consequences

- Every holder of the database connection reaches every table, so the database does not keep a Module's code from the Core's tables or from another Module's. T3 Code's features do read each other's tables (`references/t3code/apps/server/src/usage/CodexUsageHistory.ts:67-75`). This was ADR 0030's reason against tables in one database.
- A Harness Adapter is the exception. If one ever keeps data of its own on the Host, it gets a folder of its own under the Data Folder, in keeping with how strictly a Harness Adapter is kept apart (ADR 0031). Daniel confirmed this on 27 December 2026.
- A Plugin's data stays in a folder of its own, outside the Core's database (ADR 0011).
- How a Module's tables are named and how a Module hands its migrations to the Core is decided when the first Module keeps tables. None does yet: neither of vertical slice 1's two Modules, the session view and the Claude Code Harness Adapter, keeps data on the Host as far as the decisions so far show (the inference of the session that wrote ADR 0030).
- A Module's tables are reached through the same part of the Core as every other table of the database (ADR 0029).
