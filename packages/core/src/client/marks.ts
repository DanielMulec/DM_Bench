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
  switch (session.state) {
    case "waitingForUser":
    case "working":
      return Option.some(session.state);
    case "idle":
      return Option.none();
  }
};
