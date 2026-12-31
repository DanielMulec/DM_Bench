import type { HeldRecord } from "@dm-bench/core/client";
import type { QueuedMessageId, SendRefusal } from "@dm-bench/core/shapes";

import { notCarriedOutOf } from "./not-carried-out.ts";
import type { NotCarriedOut, SharedRequestFailure } from "./not-carried-out.ts";

export type QueueNotice =
  | "alreadySent"
  | "notQueued"
  | "someAlreadySent"
  | "clearedEditKept"
  | "someAlreadySentEditKept"
  | "waitsInFront"
  | "editedOneSent"
  | "editKept"
  | "editDropped";

/** Why an edit, a removal or a move of a Queued Message, or a Resume, came to nothing. */
export type QueueNotChanged =
  | { readonly _tag: "Refused"; readonly reason: SendRefusal }
  | NotCarriedOut;

export const notChangedOf = (
  failure:
    | { readonly _tag: "SendRefused"; readonly reason: SendRefusal }
    | { readonly _tag: "SessionNotFound" }
    | SharedRequestFailure,
): QueueNotChanged => {
  switch (failure._tag) {
    case "SendRefused":
      return { _tag: "Refused", reason: failure.reason };
    case "SessionNotFound":
      return { _tag: "Refused", reason: "sessionNotFound" };
    default:
      return notCarriedOutOf(failure);
  }
};

export const waitsIn = (record: HeldRecord | undefined, id: QueuedMessageId): boolean =>
  record?.queue.messages.some((message) => message.id === id) ?? true;

export const itemItWasSentAs = (record: HeldRecord | undefined, id: QueuedMessageId) =>
  record?.items.flatMap(({ content }) =>
    content._tag === "UserMessage" && content.queuedAs === id ? [content] : [],
  )[0];
