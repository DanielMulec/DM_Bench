# Subagents: models, briefs, permissions, babysitting, recovery

For the agent that launches subagents in this repo, or briefs a session in another Herdr pane.

## See every launch through

A goal you hand to a subagent stays yours until its result is delivered and checked. Each launch ends in one of two states: the result is in, or Daniel has been told what is still open and why.

## Agents and models

- **Building DM Bench:** the `worker` agent, with thinking chosen by the task's complexity up to `xhigh`.
- **Research, probes and experiments:** the `research-worker`, `scout` and `researcher` agents, on `anthropic/claude-sonnet-5-5` or `anthropic/claude-sonnet-5-6` at up to `xhigh` thinking. Escalate to `anthropic/claude-opus-5-5` or `anthropic/claude-opus-5-6` at up to `high` when Sonnet at `xhigh` falls short. Change model for a problem the model causes.
- **Claude children run on Sonnet 5.5, Sonnet 5.6, Opus 5.5 or Opus 5.6:** also where a skill names another Claude model, and on the `claude-code` adapter. There, name the bare id on the launch: `claude-sonnet-5-5`, `claude-sonnet-5-6`, `claude-opus-5-5` or `claude-opus-5-6`; an adapter launch on a 5.6 id is not run. `subagents.modelScope` in `.pi/settings.json` rejects a launch on any model outside its list.
- **Code review:** every sub-agent the `code-review` skill spawns is a `reviewer`, also when `/implement` or `/implement-spec` invokes the skill. `.pi/settings.json` sets `reviewer` to `openai/gpt-6.2-sol` at `medium`, and a review launch stays on it. What it reads and how its report is saved: "A review round's files" below.
- **Spec parity review:** the `spec-parity-reviewer` agent; `docs/agents/reference-parity.md` has who launches it, when and with what.

## Briefs

- **Any child, or a Fable 5.2 session in another pane:** read `docs/agents/briefs.md` before writing its brief or picking its thinking level. When a Claude child or such a session stops early, asks too much, adds what nobody asked for, skips its checks or is refused, `docs/agents/claude-fixes.md` has the remedies shared by every model and a section of Anthropic's tested texts for its model.
- **A DeepSeek child:** read `docs/agents/deepseek-prompting.md` before writing its brief or picking its thinking level.

## Stay available to Daniel

Every subagent runs in the background, so Daniel and you can keep talking while it works. Launch without `async: false`, also when a skill does the launching. The exception is a skill that itself says foreground, as `/code-review` does for its two sub-agents. Background describes the run, which leaves the conversation free. An app a subagent operates, such as T3 Code, Orca or a harness's own window, may sit in front on the screen when macOS requires that. Keep each babysit check to one short call and return to him: a timer or the completion notice wakes you for the next one.

### No waiting on another pane in the foreground

This is about talking to an agent that runs in another Herdr pane, in a harness of its own. A `herdr` command that waits for that agent blocks the conversation until it returns, and Daniel can only abort it. Daniel set the rule on 26 December 2026, after a `herdr agent prompt --wait` under a 600-second limit locked the conversation. It covers nothing else: subagents, a skill's own foreground steps and ordinary commands are not touched by it.

- **Never in the session Daniel talks to**: `herdr … --wait`, `herdr agent wait`, `herdr agent attach` and `herdr pane wait-output`.
- **The way**: send with `herdr agent prompt <pane> "<text>"` and no `--wait`, tell Daniel it is sent, and end the turn or go on with other work. Read the reply with one short `herdr agent read <pane> --source recent`, when Daniel's next message arrives or when a one-off timer wakes you: `subagent_schedule({ op: "create", name: "read reply", script: "return 'read the reply in pane <pane>'", at: "+2m", sessionOnly: true })`.

A Pi extension in this repo enforces the rule: `.pi/extensions/no-foreground-wait/`. In the terminal session it blocks those four `herdr` commands, also when a codemode script makes the call, and nothing else. The rules are in `rules.ts` there, checked with `node --test .pi/extensions/no-foreground-wait/rules.test.ts`. Pi loads the extension at session start or on `/reload`.

## Permissions

Subagents run with every permission and never wait on Daniel. Three settings on his Mac give that, and none is in this repo:

- **Background children load no permission extension.** `subagents.defaultExtensions` in `~/.pi/agent/settings.json` lists the extensions a child loads, and the permission system (`@gotgenes/pi-permission-system`) is left out. A child therefore asks nothing. An extension a child turns out to need is added to that list.
- **The launching session starts with `--auto-approve --unrestricted`**, added by the `pi()` function in `~/.zshrc`. Its status line shows both words. Neither flag reaches a background child, which is a separate process.
- **A child that does ask** has loaded the permission extension: an agent file or a launch named its own `extensions`. Its ask shows as a dialog in the launching session, and a child whose command looks like starting `pi` waits there until Daniel answers. Fix the extension list; do not work around it in the brief.

Observed on 24 December 2026: with the extension loaded, a child's `grep -rn "'--mode'" main/pi` waited on a dialog although the launching session was unrestricted; without it, the same command ran at once.

## Babysit

Check every running child every 5 minutes until it has finished. Daniel set that interval: shorter costs too much.

- **The check**: `scripts/babysit.sh`. It prints each running child with the time since its last update and its worktree's commits, any permission ask waiting on Daniel, and the machine's load and heat.
- **The timer**: one repeating schedule wakes you, `subagent_schedule({ op: "create", name: "babysit", script: "return 'babysit: run scripts/babysit.sh'", every: "5m", sessionOnly: true, overlap: "skip" })`. Delete it when the last child has finished.

A message sent with `subagent_steer` counts once `subagent_status` shows it as delivered. In `follow_up` mode a message can stay unread until the child finishes, so use the default mode for anything the child must know before it goes on.

## When a child stalls

Find the cause before touching the run: `scripts/babysit.sh` first, then which process holds the runner's output pipe (`lsof -p <runner pid>`).

- **Waiting on a dialog**: leave the run alone and tell Daniel what is being asked and by which child. It continues the moment he answers.
- **One slow command**: an agent launched with the `subagent_command` tool (`research-worker` has it) lets you cancel that one command with `subagent_child_command` and keep the run.

Stopping or interrupting a child that runs in a managed worktree ends its conversation: the folder is removed and `subagent_resume` is refused. Its changes are kept as a patch, and a branch holding commits found nowhere else is kept too. So:

- Stop such a run only when it cannot continue, and copy uncommitted work out first.
- Relaunch from the kept branch with `options.baseRef: "refs/heads/<kept branch>"`.
- Have every child create its output file and commit it in its first minutes, then commit after each settled section.

## A review round's files

`scripts/review-round.py` packs what the reviewers read and saves what they report; `--help` lists its options.

- **Before the launch**: `scripts/review-round.py prepare --out <folder> --base main --ticket <number>` writes the files and prints their paths. Name those paths in each reviewer's brief.
- **After both have finished**: `scripts/review-round.py save --out <report> --run-id <id> --run-id <id>` joins their reports word for word.
- **Where Pi keeps a report**: `~/.pi/agent/sessions/<checkout>/subagent-artifacts/<run-id>_reviewer_output.md`, where `<checkout>` is the launching session's folder, the one that holds `$PI_SESSION_FILE`. Other agents' reports are there under their own names.

`scripts/context-size.py` prints how many tokens your own context holds, for a report that asks for it.

## Go easy on the machine

Daniel's Mac is a fanless MacBook Air M4 with ten cores, four fast and six efficient. It slows itself down when hot, and sustained heat ages the battery. A child's model runs remotely; the local load is the commands it starts.

- **Children at once**: up to six while they read and research, at most two while they build, test or run apps.
- **`pnpm test`, `pnpm shots` and the test phase of `pnpm check`** take their turn by themselves: `scripts/solo.ts` runs one at a time across every checkout on this Mac and caps the test workers. The static and unused checks of `pnpm check` run unlocked. While one waits, it prints the id of the process that holds the lock, that process's folder where it can be read, and how long the lock has been held.
- **Every test run**, these three and any other, takes `timeout` alone, which counts a wait for the lock too, and never `taskpolicy -b`: under it the browser journeys and Host tests miss their time limits and fail falsely.
- **Other heavy commands** (builds, searches over large files) run as `taskpolicy -b timeout <seconds> <command>` when nobody is waiting on the result. `taskpolicy -b` keeps the work on the efficient cores, and the time limit ends a runaway.
- **Each babysit check reads the machine**: the last line of `scripts/babysit.sh`. One process at 100% CPU is one core of ten, so a load of 8 means 80% of the machine.
- **Back off** when the 5-minute load stays above 8 across two checks, or the check reports a thermal or performance warning: find the busiest process, cancel a runaway command, and launch nothing new until the load is back under 8.

## Work that deletes

Work that deletes or overwrites happens in a duplicate folder, unless undoing it in the original is trivial.
