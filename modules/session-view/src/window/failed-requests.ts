import type { PermissionMode, SessionItem, Turn } from "@dm-bench/core/shapes";
import { text } from "@dm-bench/core/texts";
import { useState } from "react";

import type { ConnectionFailure, NotAnswered, NotChanged, NotSent } from "../client.ts";

/** A Client Request of the message box or of a request card that was not carried out, and why. */
export type FailedRequest =
  | { readonly _tag: "NotSent"; readonly why: NotSent }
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

/** What the Window holds now of the Session. */
export interface RefusalGrounds {
  readonly record:
    | {
        readonly turns: ReadonlyArray<Pick<Turn, "id" | "end" | "permissionMode">>;
        readonly items: ReadonlyArray<Pick<SessionItem, "id" | "closing">>;
      }
    | undefined;
  /** The Permission Mode the Session is set to, once the Window holds it. */
  readonly permissionMode: PermissionMode | undefined;
}

/**
 * A failed request as the session view shows it, with whether the Window has held the Session
 * set to the Permission Mode a message was refused in since the refusal arrived.
 */
interface Shown {
  readonly failed: FailedRequest;
  readonly sessionModeSeen: boolean;
}

const refusedForOf = (failed: FailedRequest) =>
  failed._tag === "NotSent" && failed.why._tag === "Refused" ? failed.why.refusedFor : undefined;

/**
 * Whether a refusal still holds: until the Window holds its Turn, request or tasks ended, and for
 * the Turn's mode also until, once seen set to the mode refused, the Session is on the Turn's.
 */
export const stillHolds = (
  failed: FailedRequest,
  now: RefusalGrounds,
  sessionModeSeen: boolean,
): boolean => {
  const refusedFor = refusedForOf(failed);
  const itemOf = (id: string) => now.record?.items.find((item) => item.id === id);
  switch (refusedFor?._tag) {
    case undefined:
      return true;
    case "Turn":
    case "TurnInAnotherMode": {
      const turn = now.record?.turns.find(({ id }) => id === refusedFor.turnId);
      return (
        turn === undefined ||
        (turn.end === null &&
          (refusedFor._tag === "Turn" ||
            !sessionModeSeen ||
            turn.permissionMode !== now.permissionMode))
      );
    }
    case "Request": {
      const request = itemOf(refusedFor.itemId);
      return request === undefined || request.closing === null;
    }
    case "BackgroundTasks":
      return refusedFor.itemIds.some((id) => {
        const task = itemOf(id);
        return task === undefined || task.closing === null;
      });
  }
};

/** The request of the message box or of a request card that failed, until what it says holds no more. */
export const useFailedRequest = (now: RefusalGrounds) => {
  const [shown, setShown] = useState<Shown | undefined>(undefined);
  if (shown !== undefined) {
    const refusedFor = refusedForOf(shown.failed);
    const sessionModeSeen =
      shown.sessionModeSeen ||
      (refusedFor?._tag === "TurnInAnotherMode" && refusedFor.sessionMode === now.permissionMode);
    if (!stillHolds(shown.failed, now, sessionModeSeen)) {
      setShown(undefined);
    } else if (sessionModeSeen !== shown.sessionModeSeen) {
      setShown({ ...shown, sessionModeSeen });
    }
  }
  const setFailed = (failed: FailedRequest | undefined) => {
    setShown(failed === undefined ? undefined : { failed, sessionModeSeen: false });
  };
  return [shown?.failed, setFailed] as const;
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
