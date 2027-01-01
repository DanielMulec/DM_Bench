# DM Bench owns the Session Record

DM Bench persists its own append-only, linear Session Record on the Host as the source of truth for every Session. Each Harness Conversation serves only as the Harness's working memory for continuation and Catch-Up. We chose this over reading Harness files directly because vendor formats are undocumented, differ per Harness, change between versions, and (for Claude Code) expire after 30 days by default.

## Considered Options

- **Read the Harness's own files as the record**: rejected because it ties DM Bench to volatile vendor formats. Orca does this only for terminal Harnesses, which DM Bench rules out.
- **Branching tree inside one Session** (as Pi stores conversations): rejected to keep a single linear record; a branch worth keeping becomes a new Session.

## Consequences

- Session Items are never removed; a rewind marks later items rewound instead of deleting them (unlike Orca).
- Deleting a Session removes the Session Record and leaves the Harness's own files alone.
- DM Bench assumes it is the sole writer of an active Harness Conversation and does not guard against concurrent external writes.
