# A Client gets the newest part of a Session, never the whole Session Record

Because a Session Record only grows (ADR 0004), opening a Session sends a bounded newest slice in whole Session Items (matching T3 Code and Orca's targets of roughly 1 MiB, 10 Turns, and 500 items), with older pages fetched backward on demand. Note: not yet built — tracked as D-43 in `docs/departures.md` until Spec 7.

## Considered Options

- **Sending a complete copy on open or resync**: dropped on 26 December 2026. Neither app does this, and retrofitting paging later would rework reads, reconnects, Client state, and scroll restoration together.
- **A newest slice with a hole in its middle** (T3 Code for very long newest Turns): not taken. Orca's contiguous slice needs only a single backward cursor.

## Consequences

- Oversized Session Items arrive shortened and load in full when displayed.
- A fresh newest slice replaces everything the Client held for that Session, including previously loaded older pages.
- Clients cannot compute whole-Session totals (such as total usage) from the Session Items they hold.
