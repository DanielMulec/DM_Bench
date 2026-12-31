import type { SessionItem, SessionItemId, SettingsOfSession, Turn } from "@dm-bench/core/shapes";
import { text } from "@dm-bench/core/texts";
import { useAtom } from "@effect/atom-react";
import type { Exit } from "effect";
import type { Atom } from "effect/reactivity";
import { useState } from "react";

import type {
  NotCarriedOut,
  NotAnswered,
  NotChanged,
  NotSent,
  QueueNotChanged,
} from "../client.ts";

/** A Client Request of the message box or of a request card that was not carried out, and why. */
export type FailedRequest =
  | { readonly _tag: "NotSent"; readonly why: NotSent }
  | { readonly _tag: "NotAnswered"; readonly why: NotAnswered }
  | { readonly _tag: "NotStopped"; readonly why: NotCarriedOut }
  | { readonly _tag: "TaskNotStopped"; readonly why: NotCarriedOut }
  | { readonly _tag: "NotChanged"; readonly why: NotChanged }
  | { readonly _tag: "QueueNotChanged"; readonly why: QueueNotChanged };

/** What a request failed with, or that it never came to an answer. */
export const failureOrNotReached = <E>(
  exit: Exit.Failure<unknown, E>,
): E | { readonly _tag: "NotReached"; readonly detail: string } => {
  const failure = exit.cause.reasons.find((reason) => reason._tag === "Fail");
  return failure?._tag === "Fail"
    ? failure.error
    : { _tag: "NotReached", detail: String(exit.cause) };
};

const unreachableTexts = {
  NotSent: "session.notSent.unreachable",
  NotAnswered: "session.notAnswered.unreachable",
  NotStopped: "session.notStopped.unreachable",
  TaskNotStopped: "session.backgroundTasks.notStopped.unreachable",
  NotChanged: "session.notChanged.unreachable",
  QueueNotChanged: "session.notChanged.unreachable",
} as const;

// A Turn whose mode is not known, as after a plan approved in a mode not taken, is not said to run
// in a different one (#94).
const notSentText = ({
  detail,
  reason,
  turnModeUnknown,
}: Extract<NotSent, { readonly _tag: "Refused" }>): string => {
  if (reason === "itemIdTaken") {
    return text("session.refused.itemIdTaken", { detail });
  }
  return reason === "permissionModeChanged" && turnModeUnknown
    ? text("session.refused.permissionModeUnknown")
    : text(`session.refused.${reason}`);
};

const refusalText = (failed: FailedRequest): string | undefined => {
  if (failed.why._tag !== "Refused") {
    return undefined;
  }
  switch (failed._tag) {
    case "NotSent":
      return notSentText(failed.why);
    case "NotAnswered":
      return text(`session.answerRefused.${failed.why.reason}`);
    case "NotChanged":
      return text(`session.settingsRefused.${failed.why.reason}`);
    case "QueueNotChanged":
      return failed.why.detail === null
        ? text("session.settingsRefused.sessionNotFound")
        : text("problem.hostRefused", { detail: failed.why.detail });
    case "NotStopped":
    case "TaskNotStopped":
      return undefined;
  }
};

export interface RefusalGrounds {
  readonly record:
    | {
        readonly newestChange: number;
        readonly turns: ReadonlyArray<Pick<Turn, "id" | "end" | "permissionMode">>;
        readonly items: ReadonlyArray<Pick<SessionItem, "id" | "closing">>;
      }
    | undefined;
  readonly settings: Pick<SettingsOfSession, "settings" | "revision"> | undefined;
}

/**
 * Whether a refusal still holds: until the Window holds its Turn or tasks ended, and for the Turn's
 * mode also until it holds settings and the Session Record as late as the Host compared, or later,
 * on the Turn's mode.
 */
export const stillHolds = (failed: FailedRequest, now: RefusalGrounds): boolean => {
  const refusedFor =
    failed._tag === "NotSent" && failed.why._tag === "Refused" ? failed.why.refusedFor : undefined;
  const itemOf = (id: SessionItemId) => now.record?.items.find((item) => item.id === id);
  switch (refusedFor?._tag) {
    case undefined:
      return true;
    case "TurnInAnotherMode": {
      const turn = now.record?.turns.find(({ id }) => id === refusedFor.turnId);
      const onTheTurnsMode =
        now.settings !== undefined &&
        now.settings.revision >= refusedFor.settingsRevision &&
        now.record !== undefined &&
        now.record.newestChange >= refusedFor.recordChange &&
        now.settings.settings.permissionMode === turn?.permissionMode;
      return turn === undefined || (turn.end === null && !onTheTurnsMode);
    }
    case "BackgroundTasks":
      return refusedFor.itemIds.some((id) => {
        const task = itemOf(id);
        return task === undefined || task.closing === null;
      });
  }
};

/**
 * The last request of the message box or of a request card that failed, until what it says holds no
 * more. Why a message was not sent is told by its atom, also of one sent before this view was drawn.
 */
export const useFailedRequest = (
  notSentAtom: Atom.Writable<NotSent | undefined>,
  now: RefusalGrounds,
) => {
  const [notSent, setNotSent] = useAtom(notSentAtom);
  const [last, setLast] = useState<{
    readonly failed: FailedRequest | undefined;
    readonly told: NotSent | undefined;
  }>({ failed: undefined, told: undefined });
  if (notSent !== last.told) {
    setLast({
      failed: notSent === undefined ? last.failed : { _tag: "NotSent", why: notSent },
      told: notSent,
    });
  } else if (last.failed !== undefined && !stillHolds(last.failed, now)) {
    setLast({ ...last, failed: undefined });
  }
  const setFailed = (failed: FailedRequest | undefined) => {
    setLast({ failed, told: undefined });
    setNotSent(undefined);
  };
  return [last.failed, setFailed] as const;
};

/** What the session view says of a Client Request that was not carried out. */
export const failedRequestText = (failed: FailedRequest): string => {
  const refusal = refusalText(failed);
  if (refusal !== undefined) {
    return refusal;
  }
  return failed.why._tag === "AccessRefused" || failed.why._tag === "RequestIdUsed"
    ? text("problem.hostRefused", { detail: failed.why.detail })
    : text(unreachableTexts[failed._tag]);
};
