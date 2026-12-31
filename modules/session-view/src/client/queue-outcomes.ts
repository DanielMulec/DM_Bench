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

/** What is told once a Clear all met a message already sent, beside what was told of the open edit. */
export const withSomeAlreadySent = (told: QueueNotice | undefined): QueueNotice => {
  switch (told) {
    case "clearedEditKept":
    case "someAlreadySentEditKept":
      return "someAlreadySentEditKept";
    case "editedOneSent":
    case "editKept":
    case "editDropped":
      return told;
    default:
      return "someAlreadySent";
  }
};

/** What is told once the edit of a removed message was kept, beside what was told of a Clear all. */
export const withClearedEditKept = (told: QueueNotice | undefined): QueueNotice =>
  told === "someAlreadySent" ? "someAlreadySentEditKept" : "clearedEditKept";

/** Why an edit, a removal or a move of a Queued Message, or a Resume, came to nothing. */
export type QueueNotChanged =
  | { readonly _tag: "Refused"; readonly reason: SendRefusal }
  | NotCarriedOut
  | {
      /** A Clear all, one of whose answers was lost: it came to nothing only while one of `ids` waits. */
      readonly _tag: "NotAllAnswered";
      readonly detail: string;
      readonly ids: ReadonlyArray<QueuedMessageId>;
    };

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

/** What is told of the message once it no longer waits. */
export const whyNotWaiting = (
  record: HeldRecord | undefined,
  id: QueuedMessageId,
): "alreadySent" | "notQueued" =>
  itemItWasSentAs(record, id) === undefined ? "notQueued" : "alreadySent";

export const itemItWasSentAs = (record: HeldRecord | undefined, id: QueuedMessageId) =>
  record?.items.flatMap(({ content }) =>
    content._tag === "UserMessage" && content.queuedAs === id ? [content] : [],
  )[0];
