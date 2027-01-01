# A Client gets the newest part of a Session, never the whole Session Record

When a Client opens a Session, the Host sends the newest part of its Session Record in whole Session Items, bounded by a target size and count, with a mark that older parts exist. Older parts are fetched one page at a time, going back from the oldest Session Item the Client holds. We chose this because T3 Code and Orca both open a Session this way, with nearly the same targets: 1 MiB, 10 Turns and 500 items in both (`references/t3code/apps/server/src/orchestration-v2/threadHistoryPaging.ts:26-31`, `references/orca/src/shared/agent-session/agent-session-history-limits.ts:2-8`, read, not run). A Session Record only grows (ADR 0004), so a copy of all of it has no upper bound.

## Considered Options

- **A complete fresh copy for a Client that opens a Session or is too far behind**: dropped on 26 December 2026. Neither app sends its own Clients a whole Session. A reviewer inferred the cost of changing later: once Clients depend on a whole copy, the Host's reads, reconnecting, Client state and scroll restoring have to be reworked together (`docs/research/whole-architecture-review.md` on branch `research/whole-architecture-review`, an inference, not observed).
- **A newest part with a hole in its middle**, as T3 Code sends for a very long newest Turn (`references/t3code/packages/contracts/src/orchestrationV2.ts:4868-4869`, read, not run): not taken. Orca's part has no hole, and a part without one needs a single cursor.

## Consequences

- A Session Item too large for the part comes shortened, and a Client fetches its full content when it shows it.
- A fresh newest part replaces everything a Client held of that Session, the older pages it had loaded included.
- A Client cannot work out a figure for a whole Session, such as its usage, from the Session Items it holds. This is our inference.
- How an older page is asked for, and what always comes with the newest part, are in [issue #26](https://github.com/DanielMulec/DM_Bench/issues/26), points 2 and 3.
