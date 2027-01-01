# The Host saves a Client Request with the work it still owes, and acts afterwards

When accepting a Client Request, the Host atomically commits the Receipt, the state change, and any owed work (such as starting a Turn, delivering an answer, generating a title, or capturing a second Snapshot) in one transaction; a worker executes the owed work afterwards. Matching T3 Code's outbox model, the Host's reply therefore means "saved by DM Bench", never "delivered to the Harness". Each owed-work kind declares one crash rule: lost with its Harness process (`cancelled` at Host start) or safe to repeat (`takenUpAgain`).

## Considered Options

- **No outbox list; derive pending delivery from saved state per feature** (Orca): not taken. A single list keeps the crash rule explicit alongside each kind as Modules add more work.

## Consequences

- Requires an atomic multi-row store: the Core's SQLite database (ADR 0028).
- `owed_work` carries no foreign key to `sessions` so leftover cleanup (Snapshot refs, stored files) outlives Session deletion.
- Per-Session FIFO order, overtaking exceptions, retry budgets, restart settlement, second-Snapshot recovery, and Continuation rules live in `packages/core/src/owed-work/` and `packages/core/src/sending/`; the deliberate no-Turn-with-open-request hold bypass is tracked as a candidate in `docs/departures.md`.
