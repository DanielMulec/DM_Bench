# DM Bench's records live in a Data Folder of its own, never in a Project's folder

The Host keeps the Projects, the Sessions with their Session Records, the Receipts, the Pairing records and whether a Project has a Project Trust in one Data Folder of DM Bench's own, and keeps none of it inside a Project's folder. We chose this because T3 Code and Orca both do: T3 Code's database is under `~/.t3/userdata` (`references/t3code/apps/server/src/config.ts:158-162`) and Orca's records are in its app data folder (`references/orca/src/main/persistence/loading-store/user-data-path.ts:12`; both read, not run). A repository that someone clones therefore never arrives with a Session or a Project Trust in it.

## Considered Options

- **Sessions kept inside the Project's folder**, so that they travel with a repository: not taken. Neither app does it. The session's reasons, which were not put to Daniel one by one: a Project's folder is moved, renamed, deleted and cloned by other people, and a Project Trust that travelled with a clone would arrive already given. The second is the inference of the session of [What a harness may change on the user's machine while DM Bench drives it](https://github.com/DanielMulec/DM_Bench/issues/19).

## Consequences

- What happens to a Project whose folder is moved, renamed or deleted is point 15 of the resolution of [Where the Host keeps its data](https://github.com/DanielMulec/DM_Bench/issues/20).
- This is about records. Both apps let single features write into a project: T3 Code puts its checkpoints into the project's Git repository as Git objects and a hidden ref (`references/t3code/apps/server/src/vcs/GitVcsDriver.ts:2724-2737`, a reviewer's citation), and Orca writes feature files under `.orca/` (`references/orca/src/main/workspace-hooks/issue-command-file.ts:26`, `:289`; read, not run). Vertical slice 1 writes nothing into a Project's folder, and whether a later feature may is decided with that feature; [Order of what follows the first usable DM Bench](https://github.com/DanielMulec/DM_Bench/issues/14) carries the question.
- What DM Bench writes into a Harness's own files is ADR 0016.
- The one thing DM Bench writes into a Project's folder is a Session's Snapshots, into the Project's Git repository: ADR 0033.
