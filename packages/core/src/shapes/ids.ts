import { Effect, Schema } from "effect";

/**
 * The id of a Client Request, a UUID its Client makes with the request: the Host carries out the
 * requests that carry one id once. A Client that asks again passes the id of the first time, as
 * leaving it out makes a new one.
 */
export const ClientRequestId = Schema.String.check(Schema.isGUID()).pipe(
  Schema.brand("ClientRequestId"),
);
export type ClientRequestId = typeof ClientRequestId.Type;

export const newClientRequestId = Effect.sync(() =>
  ClientRequestId.make(globalThis.crypto.randomUUID()),
);

/** The Host's own id, made once for its Data Folder. */
export const HostId = Schema.String.pipe(Schema.brand("HostId"));
export type HostId = typeof HostId.Type;

export const ProjectId = Schema.String.pipe(Schema.brand("ProjectId"));
export type ProjectId = typeof ProjectId.Type;

export const SessionId = Schema.String.pipe(Schema.brand("SessionId"));
export type SessionId = typeof SessionId.Type;

/** The id of a Session Item, unique within its Session. */
export const SessionItemId = Schema.String.pipe(Schema.brand("SessionItemId"));
export type SessionItemId = typeof SessionItemId.Type;

/** The id of a Queued Message: the one it was sent under, and not that of the Session Item it becomes. */
export const QueuedMessageId = Schema.String.check(Schema.isGUID()).pipe(
  Schema.brand("QueuedMessageId"),
);
export type QueuedMessageId = typeof QueuedMessageId.Type;

export const TurnId = Schema.String.pipe(Schema.brand("TurnId"));
export type TurnId = typeof TurnId.Type;
