## Agent skills

### Issue tracker

Issues live in GitHub Issues for `DanielMulec/DM_Bench`, via the `gh` CLI. See `docs/agents/issue-tracker.md`, and save an issue or a spec to a file before reading it, as **Read an issue** there has it.

### Triage labels

The five default triage labels, each named after its role. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.

### Reference parity

Where T3 Code or Orca shows how a thing is done, DM Bench does it that way, and nothing overrules that. Read `docs/agents/reference-parity.md` before writing a spec, tickets or a proposal, before changing the Harness Contract, and on finding DM Bench doing what neither app does.

## Working in the code

- **A new Git worktree:** run `pnpm install` in it before any work. It fetches the pinned Node and installs the Git hooks, and without it Git runs no hook there.
- **Before reporting done:** run `pnpm check` and see it pass; after a change to what the Window draws, also the screenshot check in `docs/agents/interface.md`.
- **One test file:** `pnpm test <path>`. Any other tool: `pnpm exec <tool>` (`npx` stops at the pinned Node).
- **Temporary files:** put temporary scripts, logs and backups in `.scratch/` inside this checkout, not `/tmp` (worktrees share `/tmp`).
- **The Window's look:** Variant A of the session view prototype is the design; read `docs/agents/interface.md` before planning or building anything the Window draws.
- **QA journeys:** `docs/agents/qa-journeys.md` lists every journey a user can take, and how to drive one. Read it before writing a QA brief or running a QA: the brief names journeys by id, and the runner reads their lines in the file itself, not a digest. A commit that adds, changes or removes a journey edits its line.
- **Hooks:** every commit runs the pre-commit hook. When it fails, fix what it reports and commit again; never skip a hook (`--no-verify`, `VP_GIT_HOOKS=0`).
- **Closing words:** `Fixes` or `Closes` before a number in a commit's message closes that issue when the commit reaches `main`; write them only for a ticket the commit finishes.
- **Data Folders:** `~/.dmbench` is the Installed Copy's Data Folder, and the Host uses it when no folder is named. Start a Host only on a Data Folder of its own, such as a throwaway folder or the checkout's `.dmbench`; never start anything against the Installed Copy's data.
- **A Development Copy:** `pnpm dev` builds and starts one from this checkout on its own `.dmbench` and free ports, with the Window hidden; `pnpm dev --visible` shows the Window when Daniel asks to see it, and `pnpm dev --data-folder=<absolute path>` starts it on another Data Folder, such as a QA's throwaway one. It prints the Shell's process id, and `debugging-port` in its Data Folder holds the port for screenshots and clicks. `kill <that id>` quits it and its Host. `scripts/qa/` has the commands for scripted driving, a second Client's calls, fault injection and machine-state checks.
- **The Installed Copy, and the signed-in Claude Code:** read `docs/agents/installed-copy.md` before running `pnpm installed-copy`, testing an Installed Copy, starting any copy under the signed-in Claude Code, or updating DM Bench.
- **Ending a process:** end only a process you started, by the id you kept when you started it; never end a process found by matching its name (`pkill`, `killall`, `pgrep … | xargs kill`).

## Subagents

- **Building:** when your brief names you the builder, build in this session.
- **Launching a subagent, or briefing a session in another pane:** read `docs/agents/subagents.md` first, and again when a child stalls. It has the agents and their models, briefs, background runs, permissions, babysitting and recovery.
- **Code review:** the `reviewer` agent has no shell. `scripts/review-round.py` writes the files it reads and saves its report; `docs/agents/subagents.md`, "A review round's files", has the calls.
- **Read first, run for the rest:** how T3 Code, Orca or a harness behaves is read in the code under `references/`. A background subagent runs the app only for what the code cannot answer well enough for the decision at hand. A behaviour claim taken only from docs or code is reported as "not run". Read `docs/agents/experiments.md` before launching a run.

## Local reference material

`references/` is the gitignored, local-only home for material we keep needing: shallow clones of public code (the apps T3 Code and Orca, the harnesses' own repos and SDKs) and dated copies of vendor pages under `references/snapshots/<date>/`. `ls references/` lists it, and `.ignore` keeps it searchable: `ffgrep`, `fffind` and `rg` cover it. Move anything worth keeping from a scratch folder here: macOS empties `/tmp`. Read one when a decision turns on how it solves a problem or what a harness accepts, and write the solution fresh for DM Bench (ADR 0001). They exist only in the main checkout, so from a worktree reach them through the main checkout's path.

To check Effect's behaviour against the installed version, read its source: `packages/core/node_modules/effect/src`.

## Session start

- **A new Pi session for Daniel:** `scripts/new-session.sh <tab label>` opens a Herdr tab in this repo with Pi on the project's model and connects Telegram.
