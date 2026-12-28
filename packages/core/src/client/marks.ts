import { DateTime, Option } from "effect";

import type { HeldSession } from "./held.ts";

export type Mark = "waitingForUser" | "working" | "failed" | "finishedUnread";

const endedUnseen = (session: HeldSession): boolean =>
  session.turnEnd !== null &&
  (session.lastSeen === null || DateTime.isGreaterThan(session.turnEnd.at, session.lastSeen));

/**
 * The mark of a Session's row, worked out by the Client from the facts the Host sent on the row.
 * `seenNow` is true while the Session is open in a Window that is visible and in front: nothing
 * in it is unread then.
 */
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
