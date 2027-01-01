# Usage is read from the Harness Conversations a Harness keeps

DM Bench's usage screens read the Harness Conversations each Harness stores on the Host, and DM Bench persists what it scans. A Turn saves only totals: the main agent's tokens, its Model names, and one figure for other work such as subagents and compaction. Both T3 Code and Orca take per-Model figures from the Harnesses' stored conversations, so for this one metric DM Bench accepts leaning on each Harness's own file format, contrary to ADR 0004.

## Considered Options

- **Save per-Model figures on every Turn in the Session Record**: dropped because neither app does it, though it would have kept usage independent of every Harness's file format.

## Consequences

- The Session Record alone cannot break a Turn's usage down by Model; matching scanned Harness Conversations to Sessions that switched Harness is still unverified.
- Harnesses expire their stored conversations (Claude Code deletes them after 30 days by default), so scanned usage must be retained.
- Terminal-started Harness Conversations share the same storage and are scanned too; whether they are shown is decided with telemetry.
