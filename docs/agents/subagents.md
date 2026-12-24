# Subagents: permissions, babysitting, recovery

For the agent that launches subagents in this repo. Models and the code-review rule are in `AGENTS.md`.

## See every launch through

A goal you hand to a subagent stays yours until its result is delivered and checked. Each launch ends in one of two states: the result is in, or Daniel has been told what is still open and why.

## Stay available to Daniel

Every subagent runs in the background, so Daniel and you can keep talking while it works. Launch without `async: false`, also when a skill does the launching. Background describes the run, which leaves the conversation free. An app a subagent operates, such as T3 Code, Orca or a harness's own window, may sit in front on the screen when macOS requires that. Keep each babysit check to one short call and return to him: a timer or the completion notice wakes you for the next one.

## Permissions

Daniel wants subagents to run with every permission and never wait on him.

- **How it is granted.** The permission-system extension (`@gotgenes/pi-permission-system`) answers a subagent's asks in the session that launched it. Its global config allows everything, and Daniel starts sessions with auto-approve, which answers the asks subagents forward.
- **Protected asks.** One class is answered only by a human, whatever the rules say:
  - a write under `.pi/agents/` or to the extension's `config.json` files, `git add` and `git rm` of those paths included;
  - a bash command that looks like starting `pi` with flags. The pattern (`<relaxed-pi-launch>`) is loose: `grep -rn "'--mode'" main/pi` matches it.
- **Unrestricted mode** is the one thing that lifts protected asks. Daniel turns it on himself, per session: `/permission-system:unrestricted on`. It is never read from a file. Its docs promise coverage for in-process subagents; whether it reaches our background children, which run as separate processes, is unconfirmed.
- **Keep children clear of protected asks.** Tell them to search code with the `grep`, `find` and `read` tools, and to keep bash for git, `gh`, `curl` and probes.
- **Work that has to run `pi` itself** waits until Daniel has unrestricted mode on or is at the machine. Ask him before launching it.
- **Edits to `.pi/agents/` and to the permission config** happen while Daniel is at the machine: each one shows him a dialog.

## Babysit

Check every running child every 3 to 5 minutes until it has finished. Daniel set that interval: shorter costs too much.

Each check:

1. **Status**: `subagent_status({id})`.
2. **Waiting asks**: read the end of `~/.pi/agent/extensions/pi-permission-system/logs/pi-permission-system-permission-review.jsonl`. A `permission_request.waiting` entry with no later `approved` for the same requester is a child waiting on a dialog.
3. **Progress**: new commits in the child's worktree since the last check.

A message sent with `subagent_steer` counts once `subagent_status` shows it as delivered. In `follow_up` mode a message can stay unread until the child finishes, so use the default mode for anything the child must know before it goes on.

## When a child stalls

A child marked `needs_attention`, with a tool call open and no process running for it, is almost always waiting on a permission dialog. Read the review log before anything else.

- **Waiting on a dialog**: leave the run alone. Tell Daniel on Telegram what is being asked and by which child. It continues the moment he answers.
- **Any other stall**: find which process holds the runner's output pipe (`lsof -p <runner pid>`) before deciding.

Stopping or interrupting a child that runs in a managed worktree ends its conversation: the folder is removed and `subagent_resume` is refused. Its changes are kept as a patch, and a branch holding commits found nowhere else is kept too. So:

- Stop such a run only when it cannot continue, and copy uncommitted work out first.
- Relaunch from the kept branch with `options.baseRef: "refs/heads/<kept branch>"`.
- Have every child create its output file and commit it in its first minutes, then commit after each settled section.

## Go easy on the machine

Daniel's Mac is a fanless MacBook Air M4 with ten cores, four fast and six efficient. It slows itself down when hot, and sustained heat ages the battery. A child's model runs remotely; the local load is the commands it starts.

- **Children at once**: up to six while they read and research, at most two while they build, test or run apps.
- **Heavy commands** (builds, test suites, searches over large files) run as `taskpolicy -b timeout <seconds> <command>` when nobody is waiting on the result. `taskpolicy -b` keeps the work on the efficient cores, and the time limit ends a runaway.
- **Each babysit check reads the machine**: `sysctl -n vm.loadavg` and `pmset -g therm`. One process at 100% CPU is one core of ten, so a load of 8 means 80% of the machine.
- **Back off** when the 5-minute load stays above 8 across two checks, or `pmset -g therm` records a thermal or performance warning: find the busiest process, cancel a runaway command, and launch nothing new until the load is back under 8.

## Work that deletes

Work that deletes or overwrites happens in a duplicate folder, unless undoing it in the original is trivial.
