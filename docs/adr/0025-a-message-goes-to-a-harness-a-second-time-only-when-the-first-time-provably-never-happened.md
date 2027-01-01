# A message goes to a Harness a second time only when the first time provably never happened

For every message, the Host saves a first mark (`handing_at`) before starting hand-over to the Harness and a second mark (`confirmed_at`) when the Harness Adapter confirms receipt. After a crash or failure, only three states exist: provably never handed over, possibly handed over, or confirmed. Following Orca, DM Bench resends automatically only in the first case; a possibly handed-over message stays in the Session so the user can re-send it as a new message.

## Considered Options

- **Heuristic "provider turn saved" check** (T3 Code): rejected because writing a turn row before handing over text is a clue, not proof, and can double-send after a crash.
- **Auto-retrying failed hand-overs** (T3 Code's 5 tries): rejected for hand-overs in doubt.

## Consequences

- The Harness Contract must report message delivery fate (ADR 0003), and adapters read inputs uninterruptibly to avoid dropping a `StartTurn`.
- Saving `handing_at` before hand-over biases crashes toward "possibly handed over", trading occasional false doubt for no duplicate delivery.
- The guarantee holds for DM Bench crashes, not power cuts or OS crashes: SQLite runs with `synchronous = NORMAL` (Daniel, 26 December 2026; [issue #20](https://github.com/DanielMulec/DM_Bench/issues/20), point 5).
