import type { Deferred } from "effect";

import type { ItemWrite } from "../session-records/changes.ts";
import { UserMessage } from "../shapes.ts";
import type { SessionId, SessionItemId, TurnId } from "../shapes.ts";
import { handedOf, storedOf } from "./images.ts";
import type { ImageOfMessage } from "./images.ts";
import { owedMessage } from "./owed-message.ts";
import type { OwedMessage } from "./owed-message.ts";

// Until Pairing (ADR 0014), the Window's access is the only access.
export const windowAccess = "window";

/** A message of the user's, with the ids of its images as its Client named them. */
export interface Message {
  readonly sessionId: SessionId;
  readonly itemId: SessionItemId;
  readonly text: string;
  readonly images?: ReadonlyArray<string> | undefined;
  /** The access that sent it. */
  readonly sentBy: string;
  /** The id it was sent under where it waited as a Queued Message, else null. */
  readonly queuedAs: SessionItemId | null;
  /**
   * Done once the Host's answer to the one request that sends it is out, or nobody waits for that
   * answer any more. Its hand-over waits for this, whatever another request under its id is told.
   */
  readonly answered: Deferred.Deferred<void>;
}

/** A message as its Client sends it. */
export interface SentMessage extends Message {
  /** Whether the user chose to queue it where a Turn runs. */
  readonly queue?: boolean | undefined;
}

/** A message with its images as read, as it is saved into the Turn and as it is handed over. */
export const savedAndOwed = (
  { answered, itemId: id, queuedAs, sentBy, text }: Message,
  images: ReadonlyArray<ImageOfMessage>,
  turnId: TurnId,
): { readonly saved: ItemWrite; readonly owed: OwedMessage } => ({
  saved: {
    id,
    rawId: null,
    turnId,
    closing: null,
    subagent: null,
    content: new UserMessage({ text, sentBy, images: storedOf(images), queuedAs }),
  },
  owed: owedMessage({ id, text, images: handedOf(images) }, answered),
});
