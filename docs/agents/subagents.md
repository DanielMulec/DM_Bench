# Subagents: models, briefs, permissions, babysitting, recovery

For the agent that launches subagents in this repo, or briefs a session in another Herdr pane.

## See every launch through

A goal you hand to a subagent stays yours until its result is delivered and checked. Each launch ends with the result in, or Daniel told what is still open and why.

## Agents and models

- **Building DM Bench:** the `worker` agent, thinking by task complexity up to `xhigh`.
- **Research, probes and experiments:** `research-worker`, `scout` and `researcher`, on Claude Sonnet 5.5 or 5.6 up to `xhigh`; escalate to Claude Opus 5.5 or 5.6 up to `high` when Sonnet at `xhigh` falls short. Change model for a problem the model causes.
- **Claude children run on Sonnet 5.5, Sonnet 5.6, Opus 5.5 or Opus 5.6:** also where a skill names another Claude model, and on the `claude-code` adapter. Name the bare id on the launch (`claude-sonnet-5-5`, `claude-sonnet-5-6`, `claude-opus-5-5` or `claude-opus-5-6`); an adapter launch on a 5.6 id is not run. `subagents.modelScope` in `.pi/settings.json` holds the allowed ids and rejects anything outside.
- **Code review:** every sub-agent the `code-review` skill spawns is a `reviewer`, also under `/implement` or `/implement-spec`. `.pi/settings.json` sets the reviewer's model and thinking level; a review launch stays on it. What it reads and how its report is saved: "A review round's files" below.
- **Spec parity review:** `spec-parity-reviewer`; `docs/agents/reference-parity.md` has who launches it, when and with what.

## Briefs

- **Any child, or a Fable 5.2 session in another pane:** read `docs/agents/briefs.md` before writing the brief or picking thinking level. When a Claude child stops early, asks too much, adds what nobody asked for, skips checks or is refused, `docs/agents/claude-fixes.md` indexes the remedies and tested texts.
- **A DeepSeek child:** read `docs/agents/deepseek-prompting.md` before writing its brief or picking its thinking level.

## Stay available to Daniel

Every subagent runs in the background so Daniel and you can keep talking; launch without `async: false`, also when a skill launches it, unless the skill itself says foreground as `/code-review` does for its two sub-agents. An app a subagent operates, such as T3 Code, Orca or a harness window, may sit in front when macOS requires it. Keep each babysit check to one short call and return to him: a timer or completion notice wakes you for the next one.

### No waiting on another pane in the foreground

A `herdr` command that waits for an agent in another Herdr pane blocks the conversation until it returns, and Daniel can only abort it. Daniel set this rule on 26 December 2026 after a `herdr agent prompt --wait` under a 600-second limit locked the conversation. It covers nothing else: subagents, a skill's own foreground steps and ordinary commands are untouched.

- **Never in the session Daniel talks to**: `herdr … --wait`, `herdr agent wait`, `herdr agent attach`, `herdr pane wait-output`.
- **The way**: send with `herdr agent prompt <pane> "<text>"` without `--wait`, tell Daniel it is sent, and end the turn or go on with other work. Read the reply with one short `herdr agent read <pane> --source recent` when Daniel's next message arrives or a one-off timer wakes you: `subagent_schedule({ op: "create", name: "read reply", script: "return 'read the reply in pane <pane>'", at: "+2m", sessionOnly: true })`.

A Pi extension in this repo enforces the rule: `.pi/extensions/no-foreground-wait/`. In the terminal session it blocks those four `herdr` commands, also from a codemode script, and nothing else. Rules: `rules.ts` there, checked with `node --test .pi/extensions/no-foreground-wait/rules.test.ts`. Pi loads it at session start or on `/reload`.

## Permissions

Subagents run with every permission and never wait on Daniel. Three settings on his Mac give that, none in this repo:

- **Background children load no permission extension.** `subagents.defaultExtensions` in `~/.pi/agent/settings.json` lists a child's extensions and leaves out `@gotgenes/pi-permission-system`, so a child asks nothing. Add any extension a child turns out to need there.
- **The launching session starts with `--auto-approve --unrestricted`**, added by `pi()` in `~/.zshrc` (both words on its status line). Neither flag reaches a background child, a separate process.
- **A child that does ask** loaded the permission extension because an agent file or launch named its own `extensions`. Its ask shows as a dialog in the launching session, and a child whose command looks like starting `pi` waits there until Daniel answers. Fix the extension list; do not work around it in the brief.

## Babysit

Check every running child every 5 minutes until it finishes. Daniel set that interval: shorter costs too much.

- **The check**: `scripts/babysit.sh` prints each running child with time since last update and worktree commits, any permission ask waiting on Daniel, and machine load and heat.
- **The timer**: one repeating schedule wakes you, `subagent_schedule({ op: "create", name: "babysit", script: "return 'babysit: run scripts/babysit.sh'", every: "5m", sessionOnly: true, overlap: "skip" })`. Delete it when the last child finishes.

A `subagent_steer` message counts once `subagent_status` shows it delivered. In `follow_up` mode it can stay unread until the child finishes; use the default mode for anything the child must know first.

## When a child stalls

`scripts/babysit.sh` first, then which process holds the runner's output pipe (`lsof -p <runner pid>`).

- **Waiting on a dialog**: leave the run alone; tell Daniel what is asked and by which child. It continues when he answers.
- **One slow command**: an agent launched with `subagent_command` (`research-worker` has it) lets you cancel that one with `subagent_child_command` and keep the run.

Stopping or interrupting a child in a managed worktree ends its conversation: the folder is removed and `subagent_resume` is refused. Its changes are kept as a patch, and a branch holding commits found nowhere else is kept too. So:

- Stop such a run only when it cannot continue, and copy uncommitted work out first.
- Relaunch from the kept branch with `options.baseRef: "refs/heads/<kept branch>"`.
- Have every child create its output file and commit it in its first minutes, then commit after each settled section.

## A review round's files

`scripts/review-round.py` packs what reviewers read and saves what they report; `--help` lists options.

- **Before launch**: `scripts/review-round.py prepare --out <folder> --base main --ticket <number>` writes the files and prints their paths; name those paths in each reviewer's brief.
- **After both finish**: `scripts/review-round.py save --out <report> --run-id <id> --run-id <id>` joins their reports word for word.
- **Where Pi keeps a report**: `~/.pi/agent/sessions/<checkout>/subagent-artifacts/<run-id>_reviewer_output.md`, where `<checkout>` is the launching session's folder holding `$PI_SESSION_FILE`. Other agents' reports sit there under their own names.

`scripts/context-size.py` prints how many tokens your own context holds, for a report that asks.

## Go easy on the machine

Daniel's Mac is a fanless MacBook Air M4 (ten cores, four fast, six efficient). It slows when hot and sustained heat ages the battery. A child's model runs remotely; local load is the commands it starts.

- **Children at once**: up to six while reading and researching, at most two while building, testing or running apps.
- **`pnpm test`, `pnpm shots` and the test phase of `pnpm check`** take turns by themselves: `scripts/solo.ts` runs one at a time across every checkout and caps test workers; static and unused checks run unlocked. While waiting it prints the lock holder's pid, folder where readable, and hold time.
- **Every test run** (these and any other) takes `timeout` alone, which counts a lock wait too, and never `taskpolicy -b`: under it browser journeys and Host tests miss their time limits and fail falsely.
- **Other heavy commands** (builds, large searches) run as `taskpolicy -b timeout <seconds> <command>` when nobody waits on the result; `taskpolicy -b` keeps work on efficient cores and the time limit ends a runaway.
- **Each babysit check reads the machine**: last line of `scripts/babysit.sh`. One process at 100% CPU is one core of ten, so load 8 means 80% of the machine.
- **Back off** when the 5-minute load stays above 8 across two checks, or the check reports a thermal or performance warning: find the busiest process, cancel a runaway command, launch nothing new until load is back under 8.

## Work that deletes

Work that deletes or overwrites happens in a duplicate folder, unless undoing it in the original is trivial.
