# A Client files what it holds under its Host from the first vertical slice

A Client can connect to several Hosts, so from the first vertical slice on (even with only one Host) it keys everything it holds about a Project or Session by the Host's id together with the item's id. This matches T3 Code and Orca and treats the local Host as just another entry, with the Window as just another Client (ADR 0005).

## Considered Options

- **Deferring multi-Host keying until a second Host exists** (dropped consequence of ADR 0005): rejected because retrofitting Host ids later would force a rewrite of all Client state.
- **Special-casing the local Host** (Orca's Window): rejected because ADR 0005 forbids a Window-only path.
