import { Schema } from "effect";

import { requestKind } from "../receipts.ts";
import type { ClientRequest } from "../receipts.ts";
import {
  AnswerRefused,
  RenameRefused,
  RequestAnswer,
  SendRefused,
  SettingsRefused,
} from "../shapes.ts";
import type {
  ClientRequestId,
  SendRefusal,
  SessionId,
  SessionItemId,
  SettingsChange,
} from "../shapes.ts";
import type { Message } from "./starting.ts";

/** A Client Request of a Session, by the id its Client made for it. */
export interface OfSession {
  readonly requestId: ClientRequestId;
  readonly sessionId: SessionId;
}

/** A Client Request about one Session Item. */
export interface OfItem extends OfSession {
  readonly itemId: SessionItemId;
}

export interface Answer extends OfItem {
  /** The Harness Request's answer; `itemId` names the request's Session Item. */
  readonly answer: RequestAnswer;
}

export interface Rename extends OfSession {
  readonly title: string;
}

export type ChangeOfSession = OfSession & SettingsChange;

const message = requestKind("SendMessage", Schema.Undefined, SendRefused);
const stop = requestKind("StopTurn", Schema.Void, Schema.Never);
const taskStop = requestKind("StopBackgroundTask", Schema.Void, Schema.Never);
const allTasksStop = requestKind("StopAllBackgroundTasks", Schema.Void, Schema.Never);
const answer = requestKind("AnswerRequest", Schema.Void, AnswerRefused);
const settingsChange = requestKind("ChangeSessionSettings", Schema.Void, SettingsRefused);
const rename = requestKind("RenameSession", Schema.Void, RenameRefused);
const deletion = requestKind("DeleteSession", Schema.Void, Schema.Never);

const encodeAnswer = Schema.encodeSync(Schema.toCodecJson(RequestAnswer));

const liftable: ReadonlySet<SendRefusal> = new Set<SendRefusal>([
  "requestOpen",
  "turnRunning",
  "slashCommandWhileTurnRuns",
  "permissionModeChanged",
  "backgroundTasksRunning",
  "hostStopping",
]);

export const messageRequest = ({
  images = [],
  itemId,
  sessionId,
  text,
}: Message): ClientRequest<undefined, SendRefused> => ({
  id: itemId,
  kind: message,
  of: { sessionId },
  content: { text, images },
  liftable: ({ reason }) => liftable.has(reason),
});

export const stopRequest = ({ requestId, sessionId }: OfSession): ClientRequest<void, never> => ({
  id: requestId,
  kind: stop,
  of: { sessionId },
  content: null,
});

export const taskStopRequest = ({
  itemId,
  requestId,
  sessionId,
}: OfItem): ClientRequest<void, never> => ({
  id: requestId,
  kind: taskStop,
  of: { sessionId },
  content: { itemId },
});

export const allTasksStopRequest = ({
  requestId,
  sessionId,
}: OfSession): ClientRequest<void, never> => ({
  id: requestId,
  kind: allTasksStop,
  of: { sessionId },
  content: null,
});

/** The request that gives an answer; one refused while the Host stops keeps no Receipt. */
export const answerRequest = (
  given: Answer,
  hostStops: () => boolean,
): ClientRequest<void, AnswerRefused> => ({
  id: given.requestId,
  kind: answer,
  of: { sessionId: given.sessionId },
  content: { itemId: given.itemId, answer: encodeAnswer(given.answer) },
  liftable: hostStops,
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
});

export const deleteRequest = ({ requestId, sessionId }: OfSession): ClientRequest<void, never> => ({
  id: requestId,
  kind: deletion,
  of: { sessionId },
  content: null,
});
