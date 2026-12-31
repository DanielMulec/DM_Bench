import { Schema } from "effect";

import { requestKind } from "../receipts.ts";
import type { ClientRequest, RequestKind } from "../receipts.ts";
import {
  AnswerRefused,
  QueueChangeOutcome,
  RenameRefused,
  RequestAnswer,
  SendNowOutcome,
  SendRefused,
  SessionNotFound,
  SettingsRefused,
} from "../shapes.ts";
import type {
  ClientRequestId,
  ImageId,
  QueuedMessageId,
  QueueMove,
  SendRefusal,
  SessionId,
  SessionItemId,
  SettingsChange,
  TurnId,
} from "../shapes.ts";
import type { SentMessage } from "./message.ts";

/** A Client Request of a Session, by the id its Client made for it. */
export interface SessionRequest {
  readonly requestId: ClientRequestId;
  readonly sessionId: SessionId;
}

/** A Client Request about one Session Item. */
export interface SessionItemRequest extends SessionRequest {
  readonly itemId: SessionItemId;
}

export interface QueuedMessageRequest extends SessionRequest {
  readonly messageId: QueuedMessageId;
}

export interface QueuedEdit extends QueuedMessageRequest {
  readonly text: string;
  /** The ids of its images, in their order. */
  readonly images: ReadonlyArray<ImageId>;
}

export interface QueuedMove extends QueuedMessageRequest {
  readonly move: QueueMove;
}

export interface Answer extends SessionItemRequest {
  /** The Harness Request's answer; `itemId` names the request's Session Item. */
  readonly answer: RequestAnswer;
}

export interface Rename extends SessionRequest {
  readonly title: string;
}

export interface Seen extends SessionRequest {
  /** The newest ended Turn on the Session's row as the user saw it, or null for none. */
  readonly endedTurn: TurnId | null;
}

export type ChangeOfSession = SessionRequest & SettingsChange;

const message = requestKind("SendMessage", Schema.Undefined, SendRefused);
const sendNow = requestKind("SendQueuedNow", SendNowOutcome, SendRefused);
const queueEdit = requestKind("EditQueuedMessage", QueueChangeOutcome, SendRefused);
const queueRemoval = requestKind("RemoveQueuedMessage", QueueChangeOutcome, SessionNotFound);
const queueMove = requestKind("MoveQueuedMessage", QueueChangeOutcome, SessionNotFound);
const queueResume = requestKind("ResumeQueue", Schema.Void, SessionNotFound);
const stop = requestKind("StopTurn", Schema.Void, Schema.Never);
const taskStop = requestKind("StopBackgroundTask", Schema.Void, Schema.Never);
const allTasksStop = requestKind("StopAllBackgroundTasks", Schema.Void, Schema.Never);
const answer = requestKind("AnswerRequest", Schema.Void, AnswerRefused);
const settingsChange = requestKind("ChangeSessionSettings", Schema.Void, SettingsRefused);
const rename = requestKind("RenameSession", Schema.Void, RenameRefused);
const seen = requestKind("TellSessionSeen", Schema.Void, SessionNotFound);
const deletion = requestKind("DeleteSession", Schema.Never, Schema.Never);

const encodeAnswer = Schema.encodeSync(Schema.toCodecJson(RequestAnswer));

// A Session being deleted is refused as one the Host does not have, and it stays where its removal
// is not reached; one it really does not have keeps no Receipt either (#100).
const liftable: ReadonlySet<SendRefusal> = new Set<SendRefusal>([
  "sessionNotFound",
  "permissionModeChanged",
  "backgroundTasksRunning",
  "hostStopping",
  "requestOpen",
  "modeNotRunnable",
]);

const canSendRefusalBeLifted = ({ reason }: SendRefused) => liftable.has(reason);

const withoutContent =
  <A, E>(kind: RequestKind<A, E>) =>
  ({ requestId, sessionId }: SessionRequest): ClientRequest<A, E> => ({
    id: requestId,
    kind,
    of: { sessionId },
    content: null,
  });

/** `queue` left out and `queue: false` are one and the same request. */
export const messageRequest = (
  id: ClientRequestId,
  { images = [], queue = false, sessionId, text }: SentMessage,
): ClientRequest<undefined, SendRefused> => ({
  id,
  kind: message,
  of: { sessionId },
  content: { text, images, ...(queue ? { queue } : null) },
  liftable: canSendRefusalBeLifted,
});

const queueRequest = <A, E>(
  kind: RequestKind<A, E>,
  { messageId, requestId, sessionId }: QueuedMessageRequest,
  change: Pick<QueuedEdit, "images" | "text"> | Pick<QueuedMove, "move"> | null,
  canBeLifted: (refusal: E) => boolean,
): ClientRequest<A, E> => ({
  id: requestId,
  kind,
  of: { sessionId },
  content: { ...change, messageId },
  liftable: canBeLifted,
});

export const sendNowRequest = (asked: QueuedMessageRequest) =>
  queueRequest(sendNow, asked, null, canSendRefusalBeLifted);

export const queueEditRequest = (edit: QueuedEdit) =>
  queueRequest(queueEdit, edit, { text: edit.text, images: edit.images }, canSendRefusalBeLifted);

export const queueRemovalRequest = (asked: QueuedMessageRequest) =>
  queueRequest(queueRemoval, asked, null, () => true);

export const queueMoveRequest = (asked: QueuedMove) =>
  queueRequest(queueMove, asked, { move: asked.move }, () => true);

export const queueResumeRequest = (
  asked: SessionRequest,
): ClientRequest<void, SessionNotFound> => ({
  ...withoutContent(queueResume)(asked),
  liftable: () => true,
});

export const stopRequest = withoutContent(stop);

export const allTasksStopRequest = withoutContent(allTasksStop);

/** The request that deletes a Session, which is never accepted with a Receipt. */
export const deleteRequest = withoutContent(deletion);

export const taskStopRequest = ({
  itemId,
  requestId,
  sessionId,
}: SessionItemRequest): ClientRequest<void, never> => ({
  id: requestId,
  kind: taskStop,
  of: { sessionId },
  content: { itemId },
});

/**
 * The request that gives an answer, with its words as the Client sent them: under one id they stay
 * the same to the letter. One refused while the Host stops keeps no Receipt either.
 */
export const answerRequest = (
  given: Answer,
  hostStops: () => boolean,
): ClientRequest<void, AnswerRefused> => ({
  id: given.requestId,
  kind: answer,
  of: { sessionId: given.sessionId },
  content: { itemId: given.itemId, answer: encodeAnswer(given.answer) },
  liftable: ({ reason }) => reason === "sessionNotFound" || hostStops(),
});

export const settingsRequest = ({
  permissionMode,
  picks,
  plan,
  requestId,
  sessionId,
}: ChangeOfSession): ClientRequest<void, SettingsRefused> => ({
  id: requestId,
  kind: settingsChange,
  of: { sessionId },
  content: { permissionMode: permissionMode ?? null, plan: plan ?? null, picks: picks ?? null },
  liftable: ({ reason }) => reason === "sessionNotFound",
});

export const renameRequest = ({
  requestId,
  sessionId,
  title,
}: Rename): ClientRequest<void, RenameRefused> => ({
  id: requestId,
  kind: rename,
  of: { sessionId },
  content: { title },
  liftable: ({ reason }) => reason === "sessionNotFound",
});

export const seenRequest = ({
  endedTurn,
  requestId,
  sessionId,
}: Seen): ClientRequest<void, SessionNotFound> => ({
  id: requestId,
  kind: seen,
  of: { sessionId },
  content: { endedTurn },
  liftable: () => true,
});
