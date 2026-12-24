# DM Bench owns the Session Record, a harness switch is a Handoff

DM Bench keeps its own Session Record on the Host, built from the Session Items the adapters report, and everything it shows comes from that record. A Harness Conversation is the harness's working memory: a Session points to it and uses it only to let that harness continue. We chose this because Claude Code's own file has an internal format that changes between versions and is deleted after 30 days by default, and because no harness can read another's files, so a Session could not outlive a harness switch. T3 Code and Orca do the same wherever they drive a harness without a terminal.

On a harness switch the new harness starts a fresh Harness Conversation and receives a Handoff: an account of the Session so far, written as text from the Session Record and stored in it as sent.

## Considered Options

- **The harness's files are the record and DM Bench reads them**: rejected for the reasons above. Orca does this only for a harness running in a real terminal, which DM Bench rules out.
- **A translation layer between the harnesses' files**, as the vision guessed: rejected. Neither T3 Code nor Orca translates, and a translator would have to write Claude Code's file format, which Anthropic calls internal and changing between versions.
- **A tree with branches inside one Session**, as Pi stores its conversations: rejected. The Session Record is one line in the order things happened, and a branch worth keeping is a new Session with its own copy.

## Consequences

- Nothing is removed from a Session Record. A rewind marks the later Session Items as rewound, where Orca deletes them.
- The new harness learns only what the Handoff says. The earlier harness's thinking and exact tool state do not carry over.
- A Session keeps every Harness Conversation it has used, so switching back continues the earlier one and hands over only the part it missed. Dropping to "keep only the current one" later needs no change to stored data; the other direction would.
- When a Harness Conversation holds more than the Session Record (terminal use while DM Bench was idle, a stop in the middle of a Turn, an import), DM Bench catches up by reading the history back through the adapter. It adds missing Session Items and completes unfinished ones, matched by the harness's own ids, and never removes an item or changes a finished one.
- When a Harness Conversation is gone, the Session stays readable and continues through a Handoff.
- DM Bench assumes it is the only writer of a Harness Conversation while its Session uses it, and does not check this itself.
- Deleting a Session deletes the Session Record and leaves the harness's files alone.
