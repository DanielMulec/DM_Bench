# The features to look for

Each is a feature of Claude Code's terminal interface that a program driving Claude Code (through `claude -p` or Anthropic's Agent SDK) does not get for free. Look for the feature by what it does; the command name is only its label in the terminal.

| # | Terminal name | What it does |
|---|---|---|
| 1 | `/status` | Shows the state of the running conversation: Claude Code version, model, permission mode, conversation id, folder, MCP servers, signed-in account |
| 2 | `/permissions` | Shows and edits the permission rules (allow, ask, deny) |
| 3 | `/hooks` | Shows the hooks that are configured |
| 4 | `/memory` | Shows and edits the instruction files (`CLAUDE.md`, `AGENTS.md`) and what Claude saved to memory |
| 5 | `/resume` | Picks up an earlier conversation, including one that was started in the terminal (import, session history) |
| 6 | `/rewind` | Takes the conversation, the files, or both back to an earlier message |
| 7 | `/login` | Signs in to Claude Code or switches the account |
| 8 | `/add-dir` | Gives a running conversation a further folder to work in |
| 9 | `/branch` | Branches (forks) the conversation |
| 10 | `/btw` | Asks a side question whose answer does not enter the conversation |
| 11 | `/diff` | Shows what the conversation changed in the files |
| 12 | `/export` | Writes the conversation to a file or the clipboard |
| 13 | `/plugin` | Manages Claude Code plugins: install, switch on and off, marketplaces |
| 14 | `/sandbox` | Shows and changes Claude Code's sandbox settings |
| 15 | `/tasks` | Lists background work (background shell commands, background subagents) and stops one |
| 16 | `/workflows` | Browses workflow runs (a workflow is a script that runs many subagents), running and finished |
| 17 | agent teams | Several Claude Code instances that work as peers ("teammates") |
| 18 | waiting out a usage limit | When the account's 5-hour or weekly limit stops the work: what happens next (reset time shown, the message kept and sent again after the reset, a timer, nothing) |
| 19 | custom status line | The `statusLine` command a user sets in `~/.claude/settings.json`, whose output the terminal shows under the input |
| 20 | terminal session picker | Whether a conversation this program starts shows up in the terminal's own list (`claude --resume`, `claude --continue`); related: the `entrypoint` value written into the conversation file |
| 21 | mods | Code that a Claude Code plugin brings along and that draws interface inside Claude Code |
| 22 | a command typed and sent anyway | What happens when the user types the name of one of the commands above (or a made-up `/name`) into the message box and sends it |
