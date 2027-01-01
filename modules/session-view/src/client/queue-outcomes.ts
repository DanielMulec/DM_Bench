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

export const withClearedEditKept = (told: QueueNotice | undefined): QueueNotice =>
  told === "someAlreadySent" ? "someAlreadySentEditKept" : "clearedEditKept";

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

export const whyNotWaiting = (
  record: HeldRecord | undefined,
  id: QueuedMessageId,
): "alreadySent" | "notQueued" =>
  itemItWasSentAs(record, id) === undefined ? "notQueued" : "alreadySent";

export const itemItWasSentAs = (record: HeldRecord | undefined, id: QueuedMessageId) =>
  record?.items.flatMap(({ content }) =>
    content._tag === "UserMessage" && content.queuedAs === id ? [content] : [],
  )[0];
