/**
 * The mark of a Session's row, which the Client works out from the facts the Host sent on the
 * row: waiting for the user while a Harness Request of the Session is open, else working while
 * a Turn of it runs, else none. Waiting wins over working, so that a Turn that waits never
 * looks merely busy.
 */
import { Option } from "effect";

import type { HeldSession } from "./held.ts";

export type Mark = "waitingForUser" | "working";

export const markOf = (session: HeldSession): Option.Option<Mark> => {
  if (session.openRequest !== null || session.state === "waitingForUser") {
    return Option.some("waitingForUser");
  }
  return session.state === "working" ? Option.some("working") : Option.none();
};
