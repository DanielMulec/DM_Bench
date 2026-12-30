## Agent skills

### Issue tracker

Issues live in GitHub Issues for `DanielMulec/DM_Bench`, via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

The five default triage labels, each named after its role. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` and `docs/adr/` at the repo root. See `docs/agents/domain.md`.

### Reference parity

Where T3 Code or Orca shows how a thing is done, DM Bench does it that way, and nothing overrules that. Read `docs/agents/reference-parity.md` before writing a spec, tickets or a proposal, before changing the Harness Contract, and on finding DM Bench doing what neither app does.

## Working in the code

- **A new Git worktree:** run `pnpm install` in it before any work. It fetches the pinned Node and installs the Git hooks, and without it Git runs no hook there.
- **Before reporting done:** run `pnpm check` and see it pass; after a change to what the Window draws, also the screenshot check in `docs/agents/interface.md`.
- **The Window's look:** Variant A of the session view prototype is the design; read `docs/agents/interface.md` before planning or building anything the Window draws.
- **QA journeys:** `docs/agents/qa-journeys.md` lists every journey a user can take, and how to drive one. Read it before writing a QA brief or running a QA: the brief names journeys by id, and the runner reads their lines in the file itself, not a digest. A commit that adds, changes or removes a journey edits its line.
- **Hooks:** every commit runs the pre-commit hook. When it fails, fix what it reports and commit again; never skip a hook (`--no-verify`, `VP_GIT_HOOKS=0`).
- **Commit messages:** a commit's message names its ticket as `#<number>`, or holds a line `No ticket: <why>`.
- **Closing words:** `Fixes` or `Closes` before a number in a commit's message closes that issue when the commit reaches `main`; write them only for a ticket the commit finishes.
- **Data Folders:** `~/.dmbench` is the Installed Copy's Data Folder, and the Host uses it when no folder is named. Start a Host only on a Data Folder of its own, such as a throwaway folder or the checkout's `.dmbench`; never start anything against the Installed Copy's data.
- **A Development Copy:** `pnpm dev` builds and starts one from this checkout on its own `.dmbench` and free ports, with the Window hidden; `pnpm dev --visible` shows the Window when Daniel asks to see it, and `pnpm dev --data-folder=<absolute path>` starts it on another Data Folder, such as a QA's throwaway one. It prints the Shell's process id, and `debugging-port` in its Data Folder holds the port for screenshots and clicks. `kill <that id>` quits it and its Host.
- **The Installed Copy:** `pnpm installed-copy` builds it, tests it and places it as `/Applications/DM Bench.app`, or beside the running copy until that one quits; run it on `main` in the main checkout, and only when Daniel asks.
- **The Installed Copy under test:** a test or a check runs the script with `--install-dir <throwaway folder>`, outside `/tmp`, and starts the copy with `--data-folder=<throwaway folder>`. Such a run's Claude Code gets a throwaway `CLAUDE_CONFIG_DIR`, unless the check needs the signed-in Claude Code. Each throwaway `.app` is removed from Launch Services before it is deleted: `/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -u <app>`.
- **Signed-in Claude Code on a fresh Data Folder:** a Project's first Session records its folder as trusted in Claude Code before Settings can be reached. So first start the copy under a throwaway `CLAUDE_CONFIG_DIR`, add the Project, switch Project Trust off on the Settings page and quit; only then start it signed in.
- **A backup before an update:** quit DM Bench and copy its Data Folder, `~/.dmbench`, to a folder of its own.
- **Ending a process:** end only a process you started, by the id you kept when you started it; never end a process found by matching its name (`pkill`, `killall`, `pgrep … | xargs kill`).

## Subagents

- **Building DM Bench:** the `worker` agent, with thinking chosen by the task's complexity up to `xhigh`.
- **Research, probes and experiments:** the `research-worker`, `scout` and `researcher` agents, on `anthropic/claude-sonnet-5-5` or `anthropic/claude-sonnet-5-6` at up to `xhigh` thinking. Escalate to `anthropic/claude-opus-5-5` or `anthropic/claude-opus-5-6` at up to `high` when Sonnet at `xhigh` falls short. Change model for a problem the model causes.
- **Claude children run on Sonnet 5.5, Sonnet 5.6, Opus 5.5 or Opus 5.6:** also where a skill names another Claude model, and on the `claude-code` adapter. There, name the bare id on the launch: `claude-sonnet-5-5`, `claude-sonnet-5-6`, `claude-opus-5-5` or `claude-opus-5-6`; an adapter launch on a 5.6 id is not run. `subagents.modelScope` in `.pi/settings.json` rejects a launch on any model outside its list.
- **Briefs:** read `docs/agents/briefs.md` before writing a brief for a child or for a Fable 5.2 session in another pane, or picking its thinking level. When a Claude child or such a session stops early, asks too much, adds what nobody asked for, skips its checks or is refused, `docs/agents/claude-fixes.md` has the remedies shared by every model and a section of Anthropic's tested texts for its model.
- **Background only:** every subagent runs in the background, also when a skill launches it, so Daniel and the launching agent can keep talking. The exception is a skill that itself says foreground, as `/code-review` does for its two sub-agents.
- **No waiting on another pane in the foreground:** when the session Daniel talks to messages an agent in another Herdr pane, it never runs a `herdr` command that waits for that agent (`herdr … --wait`, `herdr agent wait`, `herdr agent attach`, `herdr pane wait-output`). Send, return to Daniel, and read the reply in a later short call. `docs/agents/subagents.md`, "Stay available to Daniel", has the way.
- **Permissions and babysitting:** subagents run with every permission and never wait on Daniel. The launching agent checks each running child every 5 minutes with `scripts/babysit.sh` and sees its goal through to a delivered result. Read `docs/agents/subagents.md` before launching, and when a child stalls.
- **Code review:** every sub-agent the `code-review` skill spawns runs on `openai/gpt-6.2-sol` at `medium`, also when `/implement` or `/implement-spec` invokes the skill. The `reviewer` agent has no shell: before launching it, save the diff, the commit list and the ticket to files, and name their paths in each brief.
- **A DeepSeek child:** DeepSeek publishes no prompt-writing guide for DeepSeek-V4.1-Flash; read `docs/agents/deepseek-prompting.md` before writing its brief or picking its thinking level.
- **Spec parity review:** every session that writes a spec with `/to-spec` launches the `spec-parity-reviewer` agent on the draft before publishing. It runs on `opencode-go/deepseek-v4.1-flash` at `max`. Daniel, or his Proxy, gets the findings after each round and decides on fixes and on a further round. `docs/agents/reference-parity.md` has when and with what.
- **Read first, run for the rest:** how T3 Code, Orca or a harness behaves is read in the code under `references/`. A background subagent runs the app only for what the code cannot answer well enough for the decision at hand. A behaviour claim taken only from docs or code is reported as "not run". Read `docs/agents/experiments.md` before launching a run.

## Local reference material

`references/` is the gitignored, local-only home for material we keep needing: shallow clones of public code (the apps T3 Code and Orca, the harnesses' own repos and SDKs) and dated copies of vendor pages under `references/snapshots/<date>/`. `ls references/` lists it, and `.ignore` keeps it searchable: `ffgrep`, `fffind` and `rg` cover it, so give a search for DM Bench's own files `exclude: 'references/'` when reference hits crowd the result. Move anything worth keeping from a scratch folder here: macOS empties `/tmp`. Read one when a decision turns on how it solves a problem or what a harness accepts, and write the solution fresh for DM Bench (ADR 0001). They exist only in the main checkout, so from a worktree reach them through the main checkout's path.

## Session start

- **A new Pi session for Daniel:** `scripts/new-session.sh <tab label>` opens a Herdr tab in this repo with Pi on the project's model and connects Telegram.
