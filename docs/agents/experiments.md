# Experiments: running the apps and harnesses

For the agent about to say how T3 Code, Orca or a harness behaves. Launching and babysitting the subagent that does the run: `docs/agents/subagents.md`.

## Read first, run for the rest

The code under `references/` is the first source, for behaviour too. A run costs time, Daniel's subscriptions and leftovers in his apps, so it is for what the code cannot answer well enough for the decision at hand.

- **Read under `references/`**: what imports what, where state lives, which shapes a protocol accepts, what a rule in a config file says, and what the interface draws under which condition.
- **Run the app** when reading leaves the decision open: what happens when something fails, what works without a restart, how long it takes, which processes exist, and what the installed version does where it may differ from the clone.

Before a run, write down what the records and the code already answer and the question that stays open, and tell Daniel both. The run is for that question alone.

Every behaviour claim that reaches Daniel is observed, with its evidence file named, or marked "not run" with the path and line it was read at. The installed app and the clone under `references/` can be different versions; record both in the report.

## Where things are

- **Apps**: `/Applications/Orca.app` (`orca` inside the bundle), `/Applications/T3 Code (Beta).app` (`t3`), Codex inside `/Applications/ChatGPT.app`, `/Applications/Claude.app` (closed source; leave its code unread and use Anthropic's pages under `references/snapshots/` as its read source; it holds Daniel's private chats).
- **Harnesses**: `claude`, `agy`, `pi` and `codex` are on `PATH`; GitHub Copilot is not installed.
- **Scratch folder**: `~/Projekte/dm-bench-scratch/<probe name>/`, outside this checkout; macOS leaves it alone.
- **Evidence**: `references/snapshots/<date>/<probe name>/report.md`, local only, created in the first minutes and extended after each step next to the screenshots and command output it cites.

## A run

- **Who**: a background subagent, on the model `docs/agents/subagents.md` names for probes. An app it operates may sit in front on Daniel's screen.
- **How**: the `cua-driver` skill drives a window, and an app's own command line where it has one. Harnesses run through Herdr.
- **Clicks need the window in front**: Codex, T3 Code and Orca ignored clicks sent to a background window on 24 December 2026 (`references/snapshots/2026-12-24/session-view-looks/report.md`).
- **Claude.app**: its page content has an accessibility tree only when started with `--force-renderer-accessibility`. Plain buttons take clicks in the background; pop-up menus and key presses need it in front, and Daniel's typing then lands in it, so check first that he is away (`ioreg -c IOHIDSystem`, `HIDIdleTime`). A new local session is reachable from his other devices because Remote Control is on by his setting, and after a test session is deleted the app opens one of his own. Method and leftovers: `references/snapshots/2026-12-25/claude-desktop-session-view-looks/report.md`.
- **Daniel's real data**: Orca and T3 Code hold his real projects, sessions and settings. A probe works in test projects and in copies inside the scratch folder, and leaves his as it found them. At the end it removes what it installed, puts changed settings back, and reports anything that remains.
- **A step only Daniel can take** (a system permission dialog, a sign-in): the subagent skips it, notes it in the report and goes on; the launching agent tells Daniel.
- **Antigravity**: run `agy` with `AGY_CLI_DISABLE_AUTO_UPDATE=true`; without it Antigravity updated itself during a probe.
