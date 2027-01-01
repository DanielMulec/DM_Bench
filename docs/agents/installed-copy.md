# The Installed Copy, and the signed-in Claude Code

For the agent that builds, tests or updates the Installed Copy, or starts any copy of DM Bench under the signed-in Claude Code. The rule on Data Folders is in `AGENTS.md`.

## The Installed Copy

`pnpm installed-copy` builds it, tests it and places it as `/Applications/DM Bench.app`, or beside the running copy until that one quits. Run it on `main` in the main checkout, and only when Daniel asks.

## The Installed Copy under test

- **Its folders:** a test or a check runs the script with `--install-dir <throwaway folder>`, outside `/tmp`, and starts the copy with `--data-folder=<throwaway folder>`.
- **Its Claude Code:** such a run's Claude Code gets a throwaway `CLAUDE_CONFIG_DIR`, unless the check needs the signed-in Claude Code.
- **Launch Services:** each throwaway `.app` is removed from Launch Services before it is deleted: `/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -u <app>`.

## Signed-in Claude Code on a fresh Data Folder

A Project's first Session records its folder as trusted in Claude Code before Settings can be reached. So, in this order:

1. Start the copy under a throwaway `CLAUDE_CONFIG_DIR`.
2. Add the Project.
3. Switch Project Trust off on the Settings page, and quit.
4. Only then start the copy signed in.

## A backup before an update

Quit DM Bench, then copy its Data Folder, `~/.dmbench`, to a folder of its own.
