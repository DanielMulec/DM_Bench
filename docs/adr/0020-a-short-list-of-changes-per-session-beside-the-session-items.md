# The Host keeps a short List of Changes per Session beside the Session Items

Session Items are the record. Beside them, the Host keeps roughly a day's worth of gaplessly numbered List of Changes entries per Session that record only identities of what changed (Orca's form). Slightly behind Clients receive the current rows for the named items; Clients further behind or missing from the retained tail receive a fresh newest part (ADR 0019). This avoids storing item bodies twice while fitting per-Session numbering.

## Considered Options

- **A global, content-bearing event log** (T3 Code): not taken because per-Session numbering is already chosen ([issue #7](https://github.com/DanielMulec/DM_Bench/issues/7), point 7) and duplicating bodies bloats storage.
- **No List of Changes** (diffing Session Items directly): not taken because neither app does this and it leaves deletion/queue/sync edge cases open.

## Consequences

- Entries cover Session Items and any other per-Session state sent to Clients (such as Queued Messages).
- Too many missed changes or any missing entry triggers a fresh newest part instead of incremental catch-up.
