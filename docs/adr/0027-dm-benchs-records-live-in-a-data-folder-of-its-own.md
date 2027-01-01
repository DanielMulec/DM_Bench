# DM Bench's records live in a Data Folder of its own, never in a Project's folder

The Host stores Projects, Sessions and Session Records, Receipts, Pairing records, and Project Trust in one Data Folder owned by DM Bench, never inside a Project's folder. Both T3 Code and Orca keep their records in an app data folder outside repositories, so cloning a repository never brings in another user's Session history or pre-accepted Project Trust.

## Considered Options

- **Keep Sessions inside the Project's folder** so they travel with a repository: rejected because Project folders are moved, renamed, deleted, and cloned, and traveling Project Trust would arrive already granted.

## Consequences

- What DM Bench writes into a Harness's own files is ADR 0016; the one thing it writes into a Project's folder is a Session's Snapshots in the Project's Git repository (ADR 0033).
