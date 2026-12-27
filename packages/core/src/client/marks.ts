/**
 * The mark of a Session's row, which the Client works out from the facts the Host sent on the
 * row, the first that applies:
 *
 * 1. waiting for the user while a Harness Request of the Session is open;
 * 2. working while a Turn of it runs;
 * 3. failed when its newest Turn that ended failed, or DM Bench's stop cut it, after the user
 *    last saw the Session;
 * 4. finished and unread when that Turn completed after the user last saw the Session;
 * 5. otherwise none.
 *
 * A Turn the user stopped leaves no mark. A Session the user sees now, open in a Window that
 * is visible and in front, is seen: nothing in it is unread.
 */
import { DateTime, Option } from "effect";

import type { HeldSession } from "./held.ts";

export type Mark = "waitingForUser" | "working" | "failed" | "finishedUnread";

// Whether the Session's newest Turn that ended ended after the user last saw the Session.
const endedUnseen = (session: HeldSession): boolean =>
  session.turnEnd !== null &&
  (session.lastSeen === null || DateTime.isGreaterThan(session.turnEnd.at, session.lastSeen));

/** The Session's mark, if it has one; `seenNow` while the user sees the Session. */
export const markOf = (session: HeldSession, seenNow: boolean): Option.Option<Mark> => {
  switch (session.state) {
    case "waitingForUser":
    case "working":
      return Option.some(session.state);
    case "idle":
      break;
  }
  if (seenNow || session.turnEnd === null || !endedUnseen(session)) {
    return Option.none();
  }
  switch (session.turnEnd.reason) {
    case "failed":
    case "hostStopped":
      return Option.some("failed");
    case "completed":
      return Option.some("finishedUnread");
    case "interrupted":
      return Option.none();
  }
};
