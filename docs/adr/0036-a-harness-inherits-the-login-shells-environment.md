# A Harness inherits the login shell's environment

A Harness is started with everything the user's login shell exports, as in Orca (`references/orca/src/main/runtime/agent-session/environment/structured-agent-shell-environment.ts:63-76`, read, not run), where T3 Code takes a fixed list of names (`references/t3code/apps/desktop/src/shell/DesktopShellEnvironment.ts:111-145`, read, not run). Daniel chose Orca's way on 1 January 2027, with a setting that is on at first and turns it off. A key or token that a shell profile exports reaches the Harness in its environment, as it does when the user starts the Harness in a terminal, and as one in the Host's own environment always has. DM Bench does not read or use those values for itself.

## Considered Options

- **T3 Code's fixed list of environment names**: rejected. It would hide variables the user exported in their login shell, so a Harness started in DM Bench would differ from the same Harness started in a terminal.
- **Handing the Host's own environment on unchanged**: rejected as the rule; the setting lets the user turn the login shell's additions off.

## Consequences

- The environment's values are held in the Host's memory alone and never go into a log, the Data Folder or to a Client.
- To tell whether a failed sign-in is one with Anthropic, the Claude Code Harness Adapter asks only which variables are set, by their names, whether a provider's on-off switch is on, and whether `ANTHROPIC_BASE_URL` points anywhere but to Anthropic's own `https://api.anthropic.com` (`modules/harness-claude-code/src/sign-in.ts`, read in code; [issue #126](https://github.com/DanielMulec/DM_Bench/issues/126)). For the last it compares the address in memory and keeps only the yes or no, as Orca does (`references/orca/src/main/claude/structured/startup/claude-external-auth.ts:33-49`, read, not run); Daniel chose that on 1 January 2027. It never stores or logs the address itself, and hands it to nothing but the Harness it is set for.
- Two kinds of names are left out: the marks of another agent's session, and `CLAUDE_CONFIG_DIR` from the login shell, because a line in a shell profile would otherwise move Sessions to another sign-in.
- It is built in [issue #117](https://github.com/DanielMulec/DM_Bench/issues/117).
