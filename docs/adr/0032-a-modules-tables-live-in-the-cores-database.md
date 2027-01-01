# A Module's tables live in the Core's database

A Module other than a Harness Adapter that persists Host data keeps it in tables of the Core's one SQLite database (ADR 0028), named under the Module. Following T3 Code, this lets a Module's change and the Core's change commit in one transaction without coordinating separate database files after a crash.

## Considered Options

- **A separate database file per Module** (ADR 0030, matching Orca): dropped because Core and Module writes could not commit atomically, forcing crash-recovery logic for missed updates; it mirrored ADR 0010's Module-isolation rule, which ADR 0031 replaced.

## Consequences

- SQLite does not isolate Module tables from Core tables or other Modules; every holder of the database connection reaches all tables.
- Harness Adapters remain strictly separate: if one ever stores Host data, it gets its own folder under the Data Folder (ADR 0031). Plugins likewise stay outside the Core's database (ADR 0011).
- Table naming and migration registration are deferred until the first Module keeps tables.
