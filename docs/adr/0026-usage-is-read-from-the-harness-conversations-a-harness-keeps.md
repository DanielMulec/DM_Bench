# Usage is read from the Harness Conversations a Harness keeps

DM Bench's usage screens read the Harness Conversations that each Harness keeps in its own storage on the Host, and DM Bench keeps what it has read. Figures per Model come from there; a Turn saves only totals: the main agent's tokens, the names of its Models, and one figure for other work such as subagents and compaction. We chose this because T3 Code and Orca both build their usage screens from the harnesses' stored conversations (`references/t3code/apps/server/src/usage/UsageService.ts:744`, `references/orca/src/main/claude-usage/scanner.ts:97`, read, not run), and a decision here follows the two apps unless the vision asks for something neither has. For this one kind of figure it accepts what ADR 0004 avoids: it leans on each Harness's own file format, which can change between versions.

## Considered Options

- **Each Turn saves the figures of every Model as the Harness reports them, and the Session Record is the only source of usage**: recorded on 25 December 2026 and dropped the next day, because neither app does it. T3 Code saves totals on a turn (`references/t3code/apps/server/src/provider/ClaudeTurnTokenUsage.ts:205-221`, read, not run), Orca saves how full the context is (`references/orca/src/shared/agent-session/journal/agent-session-journal-schemas.ts:237-242`, a reviewer's citation), and both take figures per model from the stored conversations. It would have kept usage free of every Harness's file format.

## Consequences

- DM Bench's own record cannot say how much each Model used in a Turn. Figures per Model for a Session depend on matching the Harness Conversations it read to that Session, through the Harness Conversation each Turn records; nobody has checked that this works for a Session that switched Harness.
- A Harness may delete its Harness Conversations, as Claude Code does after 30 days by default, so what was read is kept, as T3 Code keeps it for 92 days by default (`references/t3code/docs/user/usage.md:14`, read). Orca's Claude statistics are rebuilt from the files its scan still finds.
- A Harness Conversation started in a terminal is in the same storage, so it is read too. Whether DM Bench shows it is decided with telemetry.
- The screens and the reading are designed with telemetry. Vertical slice 1 builds only the totals on a Turn. What Daniel was told and answered is in points 1 and 2 of the resolution of [Which leave-room verdicts that follow neither app are kept](https://github.com/DanielMulec/DM_Bench/issues/33).
