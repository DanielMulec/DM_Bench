# A Harness inherits the login shell's environment

A Harness starts with everything exported by the user's login shell, matching Orca, with a default-on setting to turn login-shell additions off. Variables and keys exported in a shell profile reach the Harness just as in a terminal, while DM Bench neither reads nor uses those values for itself.

## Considered Options

- **T3 Code's fixed allowlist of variable names**: rejected because it hides variables exported in the user's login shell.
- **Host environment only**: rejected as the default; available via the opt-out setting.

## Consequences

- Environment values live only in Host memory and never enter logs, the Data Folder, or Clients; the Host's own environment still passes through whole (`docs/departures.md`).
- To tell whether a failed sign-in is with Anthropic, the Claude Code adapter checks credential variables by presence and compares `ANTHROPIC_BASE_URL` in memory to `https://api.anthropic.com`, keeping only the boolean.
- Other agents' session markers and login-shell `CLAUDE_CONFIG_DIR` are stripped so a shell profile cannot silently redirect Sessions to another sign-in.
