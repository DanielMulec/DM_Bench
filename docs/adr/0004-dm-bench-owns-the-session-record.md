# DM Bench owns the Session Record

DM Bench keeps its own Session Record on the Host: one line of the Session Items the Harness Adapters report, in the order they happened, and the source of everything DM Bench shows of what happened in that Session. A Harness Conversation is the Harness's working memory: a Session points to it and uses it to let that Harness continue and, in a Catch-Up, to bring the Session Record up to date. We chose this because Claude Code's own file has an internal format that changes between versions and is deleted after 30 days by default, and because each Harness keeps its conversations in a format of its own (from the research on the other harnesses, not re-checked), so a record that lived in one of them would be tied to that Harness. T3 Code and Orca do the same wherever they drive a harness without a terminal.

## Considered Options

- **The Harness's files are the record and DM Bench reads them**: rejected for the reasons above. Orca does this only for a harness running in a real terminal, which DM Bench rules out.
- **A tree with branches inside one Session**, as Pi stores its conversations: rejected. The Session Record is one line, and a branch worth keeping is a new Session with its own copy.

## Consequences

- No Session Item is removed from a Session Record. A rewind marks the later Session Items as rewound, where Orca deletes them.
- When a Harness Conversation holds more than the Session Record (terminal use while DM Bench was idle, a stop in the middle of a Turn, an import), a Catch-Up brings the record up to date through the Harness Adapter, for a Harness whose adapter can read the history back. It never removes a Session Item. What it may change, which includes a Session Item that DM Bench had already closed, is point 3 of the resolution of [What identifies a Session Item and what catching up may change](https://github.com/DanielMulec/DM_Bench/issues/25). This consequence first read "never removes an item or changes a finished one", with items matched "by the Harness's own ids"; both parts changed on 26 December 2026, and what identifies a Session Item is ADR 0023.
- When a Harness Conversation is gone, the Session stays readable. How it continues is ADR 0013.
- DM Bench assumes it is the only writer of a Harness Conversation while its Session uses it, and does not check this itself.
- Deleting a Session deletes the Session Record and leaves the Harness's files alone.
- Usage is apart from this, which is why the opening sentence says "of what happened in that Session", as the glossary entry Session Record does; until 26 December 2026 it read "everything DM Bench shows of that Session". A Turn's token totals are saved on the Turn, as T3 Code saves them. The usage screens read each Harness's own history files on the Host, as T3 Code and Orca build theirs, and DM Bench keeps what it has read, as T3 Code does (points 1 and 2 of the resolution of [Which leave-room verdicts that follow neither app are kept](https://github.com/DanielMulec/DM_Bench/issues/33)).
