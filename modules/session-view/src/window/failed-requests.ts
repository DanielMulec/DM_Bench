import type { TurnId } from "@dm-bench/core/shapes";
import { text } from "@dm-bench/core/texts";
import { useState } from "react";

import type { ConnectionFailure, NotAnswered, NotChanged, NotSent } from "../client.ts";

/**
 * A Client Request of the message box or of a request card that was not carried out, and why. A
 * message keeps the Turn that ran as it was sent, if one did.
 */
export type FailedRequest =
  | { readonly _tag: "NotSent"; readonly why: NotSent; readonly inTurn: TurnId | undefined }
  | { readonly _tag: "NotAnswered"; readonly why: NotAnswered }
  | { readonly _tag: "NotStopped"; readonly why: ConnectionFailure }
  | { readonly _tag: "TaskNotStopped"; readonly why: ConnectionFailure }
  | { readonly _tag: "NotChanged"; readonly why: NotChanged };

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
      return failed.why.reason === "permissionModeChanged" && failed.why.turnModeUnknown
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

/** What the Session holds now of what a refused message can have been refused for. */
export interface RefusalGrounds {
  /** The Turn that runs, if one does. */
  readonly openTurn: TurnId | undefined;
  /** Whether a Turn runs, or a sent message is still on its way to start one. */
  readonly running: boolean;
  readonly tasksOpen: boolean;
  readonly requestWaiting: boolean;
}

// A refusal for the running Turn, its Background Tasks or a waiting request is said only while that
// holds, so it does not tell the user to stop a Turn that has ended (#88).
/** Whether what a failed request says of the Session still holds. */
export const stillHolds = (failed: FailedRequest, now: RefusalGrounds): boolean => {
  if (failed._tag !== "NotSent" || failed.why._tag !== "Refused") {
    return true;
  }
  switch (failed.why.reason) {
    case "turnRunning":
    case "slashCommandWhileTurnRuns":
    case "permissionModeChanged":
      return failed.inTurn === undefined ? now.running : now.openTurn === failed.inTurn;
    case "backgroundTasksRunning":
      return now.tasksOpen;
    case "requestOpen":
      return now.requestWaiting;
    default:
      return true;
  }
};

/** The request of the message box or of a request card that failed, until what it says holds no more. */
export const useFailedRequest = (now: RefusalGrounds) => {
  const [failed, setFailed] = useState<FailedRequest | undefined>(undefined);
  if (failed !== undefined && !stillHolds(failed, now)) {
    setFailed(undefined);
  }
  return [failed, setFailed] as const;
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
