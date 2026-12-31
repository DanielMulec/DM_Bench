import type {
  ImageId,
  QueuedMessage,
  QueuedMessageId,
  QueueMove,
  SendRefusal,
  SessionItem,
  SessionItemId,
  SettingsOfSession,
  StoredImage,
  Turn,
  TurnId,
} from "@dm-bench/core/shapes";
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

/** A Stop that was not carried out, and what it was to end. */
export type UndoneStop =
  | {
      readonly _tag: "NotStopped";
      /** The Turn that was open, or null where the Window held none yet. */
      readonly turnId: TurnId | null;
      /** The request on whose card it was pressed, which can be open after its Turn was cut. */
      readonly request: SessionItemId | null;
    }
  | { readonly _tag: "TaskNotStopped"; readonly itemIds: ReadonlyArray<SessionItemId> };

/** What was asked of one Queued Message. */
export type QueuedChange = { readonly id: QueuedMessageId } & (
  | { readonly _tag: "Remove" }
  | {
      readonly _tag: "Move";
      readonly to: QueueMove;
      /** The message it was to pass, as the Window held the queue then. */
      readonly neighbourId: QueuedMessageId | undefined;
    }
  | {
      readonly _tag: "Edit";
      readonly text: string;
      readonly imageIds: ReadonlyArray<ImageId>;
    }
);

/** A Client Request of the message box or of a request card that was not carried out, and why. */
export type FailedRequest =
  | { readonly _tag: "NotSent"; readonly why: NotSent }
  | { readonly _tag: "NotAnswered"; readonly why: NotAnswered; readonly itemId: SessionItemId }
  | (UndoneStop & { readonly why: NotCarriedOut })
  | { readonly _tag: "NotChanged"; readonly why: NotChanged }
  | {
      readonly _tag: "QueueNotChanged";
      readonly why: QueueNotChanged;
      /** None for a Clear all. */
      readonly asked: QueuedChange | undefined;
    }
  | { readonly _tag: "QueueNotResumed"; readonly why: QueueNotChanged };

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
  QueueNotResumed: "session.queue.notResumed.unreachable",
} as const;

// A Turn whose mode is not known, as after a plan approved in a mode not taken, is not said to run
// in a different one (#94).
const notSentText = ({
  reason,
  turnModeUnknown,
}: Extract<NotSent, { readonly _tag: "Refused" }>): string =>
  reason === "permissionModeChanged" && turnModeUnknown
    ? text("session.refused.permissionModeUnknown")
    : text(`session.refused.${reason}`);

const queueNotChangedText = (reason: SendRefusal): string => {
  switch (reason) {
    case "sessionNotFound":
      return text("session.settingsRefused.sessionNotFound");
    case "messageEmpty":
      return text("session.refused.messageEmpty");
    case "noHarness":
    case "commandHeldBack":
    case "imagesNotTaken":
    case "imageNotFound":
    case "imageTypeNotTaken":
    case "imageTooLarge":
    case "tooManyImages":
    case "imagesTooLarge":
      return text(`session.queue.notSaved.${reason}`);
    default:
      return text("session.queue.notSaved.otherReason");
  }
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
    case "QueueNotResumed":
      return queueNotChangedText(failed.why.reason);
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
        readonly queue: {
          readonly held: boolean;
          readonly messages: ReadonlyArray<
            Pick<QueuedMessage, "id" | "text"> & {
              readonly images: ReadonlyArray<Pick<StoredImage, "id">>;
            }
          >;
        };
      }
    | undefined;
  readonly settings: Pick<SettingsOfSession, "settings" | "revision"> | undefined;
}

type Held = NonNullable<RefusalGrounds["record"]>;

const isUnchanged = (
  asked: QueuedChange,
  refused: boolean,
  messages: Held["queue"]["messages"],
): boolean => {
  const at = messages.findIndex(({ id }) => id === asked.id);
  const message = messages[at];
  if (message === undefined) {
    return false;
  }
  switch (asked._tag) {
    case "Remove":
      return true;
    case "Move": {
      const neighbourAt = messages.findIndex(({ id }) => id === asked.neighbourId);
      return neighbourAt !== -1 && (asked.to === "up" ? neighbourAt < at : neighbourAt > at);
    }
    case "Edit":
      return (
        refused ||
        message.text !== asked.text ||
        message.images.length !== asked.imageIds.length ||
        message.images.some(({ id }, place) => id !== asked.imageIds[place])
      );
  }
};

const isUndone = (
  failed: Exclude<FailedRequest, { readonly _tag: "NotSent" | "QueueNotResumed" }>,
  { items, queue, turns }: Held,
): boolean => {
  const isOpen = (itemId: SessionItemId) =>
    items.some(({ closing, id }) => id === itemId && closing === null);
  const refused = failed.why._tag === "Refused";
  switch (failed._tag) {
    case "NotStopped": {
      const { request, turnId } = failed;
      return (
        (turnId === null && request === null) ||
        turns.some(({ end, id }) => id === turnId && end === null) ||
        (request !== null && isOpen(request))
      );
    }
    case "TaskNotStopped":
      return failed.itemIds.some(isOpen);
    case "NotAnswered":
      return refused || isOpen(failed.itemId);
    case "QueueNotChanged":
      return failed.asked === undefined || isUnchanged(failed.asked, refused, queue.messages);
    case "NotChanged":
      return true;
  }
};

/**
 * Whether a refusal still holds: until the Window holds its Turn, tasks or request ended, and for the
 * Turn's mode also until it holds settings and the Session Record as late as the Host compared, or later,
 * on the Turn's mode. A request with a lost answer holds until the Session Record shows it done.
 */
export const stillHolds = (failed: FailedRequest, now: RefusalGrounds): boolean => {
  if (failed.why._tag === "NotAllAnswered") {
    const { ids } = failed.why;
    return now.record?.queue.messages.some(({ id }) => ids.includes(id)) ?? true;
  }
  if (failed._tag === "QueueNotResumed") {
    return now.record?.queue.held ?? true;
  }
  if (failed._tag !== "NotSent") {
    return now.record === undefined || isUndone(failed, now.record);
  }
  const refusedFor = failed.why._tag === "Refused" ? failed.why.refusedFor : undefined;
  const itemOf = (id: SessionItemId) => now.record?.items.find((item) => item.id === id);
  const mayBeOpen = (id: SessionItemId) => (itemOf(id)?.closing ?? null) === null;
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
      return refusedFor.itemIds.some(mayBeOpen);
    case "OpenRequest":
      return mayBeOpen(refusedFor.itemId);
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
  switch (failed.why._tag) {
    case "AccessRefused":
      return text("problem.hostRefused", { detail: failed.why.detail });
    case "RequestIdUsed":
      return text("problem.requestIdUsed");
    case "NotAllAnswered":
      return text("session.queue.notAllAnswered");
    default:
      return text(unreachableTexts[failed._tag]);
  }
};
