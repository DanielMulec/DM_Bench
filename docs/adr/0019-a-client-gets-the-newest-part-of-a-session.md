# A Client gets the newest part of a Session, never the whole Session Record

When a Client opens a Session, the Host sends the newest part of its Session Record in whole Session Items, bounded by a target size and count, with a mark that older parts exist. Older parts are fetched one page at a time, going back from the oldest Session Item the Client holds. We chose this because T3 Code and Orca both open a Session this way, with nearly the same targets: 1 MiB, 10 user turns and 500 items in T3 Code (`references/t3code/apps/server/src/orchestration-v2/threadHistoryPaging.ts:26-31`), and 1 MiB, 10 Turns and 500 items in Orca (`references/orca/src/shared/agent-session/agent-session-history-limits.ts:2-8`, `references/orca/src/main/native-chat/agent-session-wire/publication/history/agent-session-history-page-bounds.ts:35`; all read, not run). A Session Record only grows (ADR 0004), so a copy of all of it has no upper bound.

## Considered Options

- **A complete fresh copy for a Client that opens a Session or is too far behind**: we decided this first, in [The split between host and remote](https://github.com/DanielMulec/DM_Bench/issues/7) (point 7) and [Who owns the session record](https://github.com/DanielMulec/DM_Bench/issues/6) (point 8), and dropped it on 26 December 2026. Neither app sends its own Clients a whole Session. A reviewer of the decisions so far inferred the cost of changing it later: once Clients depend on a whole copy, the Host's reads, reconnecting, the Client's state and scroll restoring have to be reworked together (`docs/research/whole-architecture-review.md` on the branch `research/whole-architecture-review`, the report on the inner structure and stack; an inference, not observed).
- **A newest part with a hole in its middle**, as T3 Code sends for a very long newest Turn (`references/t3code/packages/contracts/src/orchestrationV2.ts:4868-4869`, read, not run): not taken. Orca's part has no hole, and a part without one needs a single cursor.

## Consequences

- Whatever the newest part cuts off, it carries every Harness Request that can still be answered, the state and start of the running Turn, and the messages waiting to be sent.
- A Session Item too large for the part comes shortened, and a Client fetches its full content when it shows it.
- The part can end inside a Turn, as in both apps.
- A Client asks for an older page with a cursor the Host handed out and never builds one itself.
- A fresh newest part replaces everything a Client held of that Session, the older pages it had loaded included.
- A Client cannot work out a figure for a whole Session, such as its usage, from the Session Items it holds. This is our inference; neither app sends such a total.
