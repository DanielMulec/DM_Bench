import { text } from "@dm-bench/core/texts";
import type { HarnessDescription } from "@dm-bench/core/shapes";

import { workedFor } from "../client.ts";
import type { ShownTurn } from "../client.ts";
import { duration } from "./duration.ts";
import { reportedBackText } from "./task-kind.tsx";

/**
 * The line an ended Turn's work folds behind: how long it worked, and for a Turn the Harness
 * started by itself, what reported back, or that the Harness went on by itself when the Turn
 * names no Background Task the Client holds.
 */
export const turnSummary = (shown: ShownTurn, harness: HarnessDescription | null): string => {
  const worked = shown.turn === undefined ? "" : duration(workedFor(shown.turn));
  if (shown.turn?.harnessStarted === null || shown.turn === undefined) {
    return text("session.workedFor", { duration: worked });
  }
  const opener = shown.openedBy?.content;
  if (opener?._tag === "BackgroundTask") {
    return text(reportedBackText(opener.kind), { duration: worked });
  }
  return harness === null
    ? text("session.wentOnByItselfUnnamed", { duration: worked })
    : text("session.wentOnByItself", { harness: harness.name, duration: worked });
};
