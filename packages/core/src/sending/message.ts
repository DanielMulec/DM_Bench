import type { ItemWrite } from "../session-records/changes.ts";
import { UserMessage } from "../shapes.ts";
import type { SessionId, SessionItemId, TurnId } from "../shapes.ts";
import { handedOf, storedOf } from "./images.ts";
import type { ImageOfMessage } from "./images.ts";
import { owedMessage } from "./owed-message.ts";
import type { OwedMessage } from "./owed-message.ts";

// Until Pairing (ADR 0014), the Window's access is the only access.
const windowAccess = "window";

/** A message of the user's, with the ids of its images as its Client named them. */
export interface Message {
  readonly sessionId: SessionId;
  readonly itemId: SessionItemId;
  readonly text: string;
  readonly images?: ReadonlyArray<string> | undefined;
}

/** A message with its images as read, as it is saved into the Turn and as it is handed over. */
export const savedAndOwed = (
  { itemId: id, text }: Message,
  images: ReadonlyArray<ImageOfMessage>,
  turnId: TurnId,
): { readonly saved: ItemWrite; readonly owed: OwedMessage } => ({
  saved: {
    id,
    rawId: null,
    turnId,
    closing: null,
    subagent: null,
    content: new UserMessage({ text, sentBy: windowAccess, images: storedOf(images) }),
  },
  owed: owedMessage({ id, text, images: handedOf(images) }),
});
