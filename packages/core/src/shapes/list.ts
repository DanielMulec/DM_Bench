import { Schema } from "effect";
import { ProjectId, SessionId, SessionItemId, TurnId } from "./ids.ts";
import { Project } from "./sessions.ts";
import { TurnEndReason } from "./turns.ts";

/**
 * A Session's state, read from its Session Record: waiting for the user while a Harness
 * Request of it is open, working while a Turn of it runs, otherwise idle. The Host works out
 * no mark from it; the Client does.
 */
export const SessionState = Schema.Literals(["idle", "working", "waitingForUser"]);
export type SessionState = typeof SessionState.Type;

/**
 * How and when a Session's newest Turn that ended ended, as its row carries it. Only a completed
 * Turn's end is held; one that says otherwise is refused whole.
 */
export class RowTurnEnd extends Schema.Class<RowTurnEnd, { readonly brand: unique symbol }>(
  "RowTurnEnd",
)(
  Schema.Struct({
    turn: TurnId,
    at: Schema.DateTimeUtcFromMillis,
    reason: TurnEndReason,
    /**
     * Whether the Host holds the end back because work of the Session goes on that the user waits
     * for, or a Harness Request waits for the user: no Client tells him that the Turn finished
     * before it is not held.
     */
    held: Schema.Boolean,
  }).check(
    Schema.makeFilter(
      (end: { readonly reason: TurnEndReason; readonly held: boolean }) =>
        !end.held || end.reason === "completed" || "Only a completed Turn's end is held",
      { expected: "an end that is held only where the Turn completed" },
    ),
  ),
) {}

/**
 * A Session's row in the list of Projects and Sessions: light, and drawn without any Session
 * Item. It waits for the user exactly when it names an open Harness Request; a row that says
 * otherwise is refused whole.
 */
export class SessionRow extends Schema.Class<SessionRow, { readonly brand: unique symbol }>(
  "SessionRow",
)(
  Schema.Struct({
    id: SessionId,
    projectId: ProjectId,
    /**
     * The Session's title, its name, or null while it has none, as before its first message;
     * the interface has its own words for a Session without one.
     */
    title: Schema.NullOr(Schema.String),
    state: SessionState,
    /** The Session Item of the Session's oldest open Harness Request, or null while none waits. */
    openRequest: Schema.NullOr(SessionItemId),
    /**
     * The latest of when the Session was started, when the user last sent a message in it and
     * when its newest Turn ended, by the Host's clock. The Host keeps these dates rising, so
     * that of two Sessions the one with the later activity always has the later date.
     */
    lastActivity: Schema.DateTimeUtcFromMillis,
    /** How and when the Session's newest Turn that ended ended, or null while none has. */
    turnEnd: Schema.NullOr(RowTurnEnd),
    /**
     * When the user last saw the Session, by the Host's clock, or null while the user never
     * has. It only moves forward and is the same for every Client.
     */
    lastSeen: Schema.NullOr(Schema.DateTimeUtcFromMillis),
  }).check(
    Schema.makeFilter(
      (row: { readonly state: SessionState; readonly openRequest: SessionItemId | null }) =>
        (row.state === "waitingForUser") === (row.openRequest !== null) ||
        "A row waits for the user exactly when it names an open Harness Request",
      { expected: "a row that waits for the user exactly when it names an open Harness Request" },
    ),
  ),
) {}

/** A Project with the rows of its Sessions, the one with the newest activity first. */
export class ProjectWithSessions extends Schema.Class<
  ProjectWithSessions,
  { readonly brand: unique symbol }
>("ProjectWithSessions")({
  project: Project,
  sessions: Schema.Array(SessionRow),
}) {}

/** The complete list of Projects and Sessions, every Project in the order it was added. */
export class WholeList extends Schema.TaggedClass<WholeList, { readonly brand: unique symbol }>()(
  "WholeList",
  {
    projects: Schema.Array(ProjectWithSessions),
  },
) {}

/** A change of the list: a Project was made for a folder. */
export class ProjectAdded extends Schema.TaggedClass<
  ProjectAdded,
  { readonly brand: unique symbol }
>()("ProjectAdded", {
  project: Project,
}) {}

/** A change of the list: a Project's own settings changed, sent as the whole Project. */
export class ProjectChanged extends Schema.TaggedClass<
  ProjectChanged,
  { readonly brand: unique symbol }
>()("ProjectChanged", {
  project: Project,
}) {}

/** A change of the list: a Session was started, with its first row. */
export class SessionStarted extends Schema.TaggedClass<
  SessionStarted,
  { readonly brand: unique symbol }
>()("SessionStarted", {
  row: SessionRow,
}) {}

/** A change of the list: a Session's row changed, sent as the whole row. */
export class SessionRowChanged extends Schema.TaggedClass<
  SessionRowChanged,
  { readonly brand: unique symbol }
>()("SessionRowChanged", {
  row: SessionRow,
}) {}

/** A change of the list: a Session was deleted, and the list holds it no more. */
export class SessionGone extends Schema.TaggedClass<
  SessionGone,
  { readonly brand: unique symbol }
>()("SessionGone", {
  sessionId: SessionId,
}) {}

/** A change of the list of Projects and Sessions, in the order it was saved. */
export type ListChange =
  | ProjectAdded
  | ProjectChanged
  | SessionStarted
  | SessionRowChanged
  | SessionGone;

/**
 * What subscribing to the list streams: the complete list first, which replaces what the
 * Client held, then every later change in the order it was saved.
 */
export const ListUpdate = Schema.Union([
  WholeList,
  ProjectAdded,
  ProjectChanged,
  SessionStarted,
  SessionRowChanged,
  SessionGone,
]);
export type ListUpdate = typeof ListUpdate.Type;
