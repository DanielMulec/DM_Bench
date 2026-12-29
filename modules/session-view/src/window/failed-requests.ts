import { text } from "@dm-bench/core/texts";
import type { Turn } from "@dm-bench/core/shapes";

import type { ConnectionFailure, NotAnswered, NotChanged, NotSent } from "../client.ts";

/**
 * A Client Request of the message box or of a request card that was not carried out, and why. A
 * message not sent keeps whether the running Turn's Permission Mode was not known as it was sent.
 */
export type FailedRequest =
  | { readonly _tag: "NotSent"; readonly why: NotSent; readonly turnModeUnknown: boolean }
  | { readonly _tag: "NotAnswered"; readonly why: NotAnswered }
  | { readonly _tag: "NotStopped"; readonly why: ConnectionFailure }
  | { readonly _tag: "TaskNotStopped"; readonly why: ConnectionFailure }
  | { readonly _tag: "NotChanged"; readonly why: NotChanged };

/** A message not sent, while `openTurn` ran as the user sent it. */
export const notSent = (why: NotSent, openTurn: Turn | undefined): FailedRequest => ({
  _tag: "NotSent",
  why,
  turnModeUnknown: openTurn !== undefined && openTurn.permissionMode === null,
});

const unreachableTexts = {
  NotSent: "session.notSent.unreachable",
  NotAnswered: "session.notAnswered.unreachable",
  NotStopped: "session.notStopped.unreachable",
  TaskNotStopped: "session.backgroundTasks.notStopped.unreachable",
  NotChanged: "session.notChanged.unreachable",
} as const;

// A Turn whose mode is not known, as after a plan approved in a mode not taken, is not said to run
// in a different one (#94).
const refusalText = (failed: FailedRequest): string | undefined => {
  if (failed.why._tag !== "Refused") {
    return undefined;
  }
  switch (failed._tag) {
    case "NotSent":
      return failed.why.reason === "permissionModeChanged" && failed.turnModeUnknown
        ? text("session.refused.permissionModeUnknown")
        : text(`session.refused.${failed.why.reason}`);
    case "NotAnswered":
      return text(`session.answerRefused.${failed.why.reason}`);
    case "NotChanged":
      return text(`session.settingsRefused.${failed.why.reason}`);
    case "NotStopped":
    case "TaskNotStopped":
      return undefined;
  }
};

/** What the session view says of a Client Request that was not carried out. */
export const failedRequestText = (failed: FailedRequest): string => {
  const refusal = refusalText(failed);
  if (refusal !== undefined) {
    return refusal;
  }
  return failed.why._tag === "AccessRefused"
    ? text("problem.hostRefused", { detail: failed.why.detail })
    : text(unreachableTexts[failed._tag]);
};
