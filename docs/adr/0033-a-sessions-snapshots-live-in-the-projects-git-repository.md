# A Session's Snapshots live in the Project's Git repository

DM Bench keeps each Snapshot of a Session's Working Folder as an unbranched commit in the Project's own Git repository under `refs/dm-bench/snapshots/<Session>/<Turn>/before` and `…/after`, captured through a temporary index in the Data Folder. It is the sole exception to ADR 0027. Both T3 Code and Orca store checkpoints this way so Git deduplicates unchanged files, tracks content by hash, and keeps objects ready for rewind.

## Considered Options

- **A separate store or Git repository in the Data Folder**: rejected because neither app does it and it would duplicate files the Project's repository already holds.

## Consequences

- Captures use low-level Git plumbing with hooks, reflogs, signing, and automatic cleanup off, leaving the user's index, `HEAD`, branches, stash, and files untouched (never running `git init`, `git commit`, `git stash`, or `git gc`).
- Snapshot refs are visible to anyone listing all refs in the repository; deleting a Session removes its refs via owed work (ADR 0024), leaving objects to Git's own cleanup.
- All configured repository filters are disabled and their matched files excluded (`docs/departures.md`, D-17); unreadable tracked files keep the user's index version rather than `HEAD`'s (candidate departure).
