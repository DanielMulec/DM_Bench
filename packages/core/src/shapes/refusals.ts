import { Schema } from "effect";
import { Count } from "./counts.ts";
import { ClientRequestId, ProjectId, SessionId, SessionItemId, TurnId } from "./ids.ts";

export class AccessRefused extends Schema.TaggedError<
  AccessRefused,
  { readonly brand: unique symbol }
>()("AccessRefused", {
  message: Schema.String,
}) {}

/**
 * A Client Request under an id another request has: by its Receipt, or because it is still being
 * carried out, as a waiting message or a delete is. Nothing was changed. A message, whose id is its
 * Session Item's, is refused as `itemIdTaken` instead.
 */
export class RequestIdUsed extends Schema.TaggedError<
  RequestIdUsed,
  { readonly brand: unique symbol }
>()("RequestIdUsed", {
  requestId: ClientRequestId,
  message: Schema.String,
}) {}

export class FolderRefused extends Schema.TaggedError<
  FolderRefused,
  { readonly brand: unique symbol }
>()("FolderRefused", {
  folder: Schema.String,
  message: Schema.String,
}) {}

export class SessionNotFound extends Schema.TaggedError<
  SessionNotFound,
  { readonly brand: unique symbol }
>()("SessionNotFound", {
  sessionId: SessionId,
}) {}

/** Why the images a message names cannot be handed to the Harness. */
export const MessageImagesRefusal = Schema.Literals([
  "imagesNotTaken",
  "imageNotFound",
  "imageTypeNotTaken",
  "imageTooLarge",
  "tooManyImages",
  "imagesTooLarge",
]);
export type MessageImagesRefusal = typeof MessageImagesRefusal.Type;

/**
 * Why a message was not taken, or a Queued Message not sent now or not edited. `modeNotRunnable`: the
 * Session's Permission Mode cannot run what it was queued with; `notRunnable`: some of that is offered
 * no more; `permissionModeChanged`: the running Turn's mode is another one, or unknown.
 */
export const SendRefusal = Schema.Literals([
  "itemIdInvalid",
  "noHarness",
  "sessionNotFound",
  "permissionModeChanged",
  "itemIdTaken",
  ...MessageImagesRefusal.literals,
  "commandHeldBack",
  "backgroundTasksRunning",
  "hostStopping",
  "requestOpen",
  "turnStopping",
  "modeNotRunnable",
  "notRunnable",
  "messageEmpty",
]);
export type SendRefusal = typeof SendRefusal.Type;

export const RefusedFor = Schema.Union([
  Schema.TaggedStruct("TurnInAnotherMode", {
    turnId: TurnId,
    /** The `revision` of the Session's settings the Turn's mode was compared with. */
    settingsRevision: Count,
    /** The number of the Session Record's newest change as the Turn's mode was compared. */
    recordChange: Count,
  }),
  Schema.TaggedStruct("BackgroundTasks", { itemIds: Schema.NonEmptyArray(SessionItemId) }),
  /** The Harness Request that waited for its answer, by its Session Item. */
  Schema.TaggedStruct("OpenRequest", { itemId: SessionItemId }),
]);
export type RefusedFor = typeof RefusedFor.Type;

export class SendRefused extends Schema.TaggedError<
  SendRefused,
  { readonly brand: unique symbol }
>()("SendRefused", {
  reason: SendRefusal,
  message: Schema.String,
  refusedFor: Schema.optionalKey(RefusedFor),
}) {}

export const AnswerRefusal = Schema.Literals([
  "sessionNotFound",
  "requestNotFound",
  "requestNotOpen",
  "answerNotOffered",
  "noTurnWaiting",
]);
export type AnswerRefusal = typeof AnswerRefusal.Type;

export class AnswerRefused extends Schema.TaggedError<
  AnswerRefused,
  { readonly brand: unique symbol }
>()("AnswerRefused", {
  reason: AnswerRefusal,
  message: Schema.String,
}) {}

/**
 * Why a change of what a Session is set to was not taken. `notDeclared`: the Harness Adapter
 * does not declare the value.
 */
export const SettingsRefusal = Schema.Literals(["sessionNotFound", "notDeclared"]);
export type SettingsRefusal = typeof SettingsRefusal.Type;

export class SettingsRefused extends Schema.TaggedError<
  SettingsRefused,
  { readonly brand: unique symbol }
>()("SettingsRefused", {
  reason: SettingsRefusal,
  message: Schema.String,
}) {}

/** Why a rename was not taken: `titleEmpty` is a title empty once its whitespace is collapsed. */
export const RenameRefusal = Schema.Literals(["titleEmpty", "sessionNotFound"]);
export type RenameRefusal = typeof RenameRefusal.Type;

export class RenameRefused extends Schema.TaggedError<
  RenameRefused,
  { readonly brand: unique symbol }
>()("RenameRefused", {
  reason: RenameRefusal,
  message: Schema.String,
}) {}

export class ProjectNotFound extends Schema.TaggedError<
  ProjectNotFound,
  { readonly brand: unique symbol }
>()("ProjectNotFound", {
  projectId: ProjectId,
}) {}
