# DM Bench owns the Session Record

DM Bench keeps its own Session Record on the Host: one line of the Session Items the Harness Adapters report, in the order they happened, and the source of everything DM Bench shows of that Session. A Harness Conversation is the Harness's working memory: a Session points to it and uses it only to let that Harness continue. We chose this because Claude Code's own file has an internal format that changes between versions and is deleted after 30 days by default, and because each Harness keeps its conversations in a format of its own (from the research on the other harnesses, not re-checked), so a record that lived in one of them would be tied to that Harness. T3 Code and Orca do the same wherever they drive a harness without a terminal.

## Considered Options

- **The Harness's files are the record and DM Bench reads them**: rejected for the reasons above. Orca does this only for a harness running in a real terminal, which DM Bench rules out.
- **A tree with branches inside one Session**, as Pi stores its conversations: rejected. The Session Record is one line, and a branch worth keeping is a new Session with its own copy.
- **A conversation of its own for each subagent**, with one Session Item in the parent that points to it, as T3 Code stores a subagent's work (`references/t3code/packages/contracts/src/orchestrationV2.ts:2477-2482`, read, not run): rejected. A subagent's Session Items are in the one line, and each records which subagent made it, as Orca does (`references/orca/src/shared/agent-session/journal/agent-session-journal-types.ts:329-340`, read, not run).

## Consequences

- No Session Item is removed from a Session Record. A rewind marks the later Session Items as rewound, where Orca deletes them.
- When a Harness Conversation holds more than the Session Record (terminal use while DM Bench was idle, a stop in the middle of a Turn, an import), a Catch-Up brings the record up to date through the Harness Adapter, for a Harness whose adapter can read the history back. A Catch-Up adds missing Session Items and may overwrite an answer, thinking or a tool call with the form the Harness's history holds, also one that DM Bench had closed itself; the earlier text is not kept. Orca does this for Claude Code and Codex (`references/orca/src/main/claude/transcripts/claude-transcript-import-batches.ts:67-69`, read, not run), and T3 Code has no Catch-Up to compare. A Catch-Up never removes a Session Item and never changes a user's message or a closed Turn. This consequence first read "never removes an item or changes a finished one", matched "by the Harness's own ids"; both parts changed on 26 December 2026. Every rule of a Catch-Up is in the resolution of [What identifies a Session Item and what catching up may change](https://github.com/DanielMulec/DM_Bench/issues/25), and what identifies a Session Item is ADR 0023.
- When a Harness Conversation is gone, the Session stays readable. How it continues is ADR 0013.
- DM Bench assumes it is the only writer of a Harness Conversation while its Session uses it, and does not check this itself.
- Deleting a Session deletes the Session Record and leaves the Harness's files alone.
