import { Effect, Schema } from "effect";
import { ProjectId, SessionId } from "./ids.ts";
import { SessionItem } from "./items.ts";
import { emptyQueue, SessionQueue } from "./queue.ts";
import { Turn } from "./turns.ts";

export class Project extends Schema.Class<Project, { readonly brand: unique symbol }>("Project")({
  id: ProjectId,
  folder: Schema.String,
  /**
   * Whether Project Trust is on for this Project; it counts only while it is on for all
   * Projects too.
   */
  projectTrust: Schema.Boolean,
}) {}

export class Session extends Schema.Class<Session, { readonly brand: unique symbol }>("Session")({
  id: SessionId,
  projectId: ProjectId,
  /** The number of the Session's newest saved change, 0 while it has none. */
  newestChange: Schema.Int,
  /**
   * When the Session last changed, by the Host's clock. The Host keeps these dates rising,
   * so that of two Sessions the one that changed later always has the later date.
   */
  changedAt: Schema.DateTimeUtcFromMillis,
}) {}

/** The whole of a Session as saved, with the number of its newest change in `session`. */
export class WholeSession extends Schema.TaggedClass<
  WholeSession,
  { readonly brand: unique symbol }
>()("WholeSession", {
  session: Session,
  items: Schema.Array(SessionItem),
  turns: Schema.Array(Turn),
  queue: SessionQueue.pipe(Schema.withConstructorDefault(Effect.succeed(emptyQueue))),
}) {}

/**
 * One saved change of a Session: its number, one more than the change before it within the
 * Session, and the whole of what it changed, as saved.
 */
export class SessionChange extends Schema.TaggedClass<
  SessionChange,
  { readonly brand: unique symbol }
>()("SessionChange", {
  number: Schema.Int,
  items: Schema.Array(SessionItem),
  turns: Schema.Array(Turn),
  /** Null where the change left the queue as it was. */
  queue: Schema.NullOr(SessionQueue).pipe(Schema.withConstructorDefault(Effect.succeed(null))),
}) {}

/** What opening a Session streams: the whole Session first, then every later change. */
export const SessionUpdate = Schema.Union([WholeSession, SessionChange]);
export type SessionUpdate = typeof SessionUpdate.Type;
