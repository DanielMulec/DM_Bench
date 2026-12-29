import { Schema } from "effect";
import { ProjectId, SessionId, SessionItemId, TurnId } from "./ids.ts";
import { PermissionMode } from "./settings.ts";

export class AccessRefused extends Schema.TaggedError<
  AccessRefused,
  { readonly brand: unique symbol }
>()("AccessRefused", {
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

/**
 * Why a message was not taken: `turnRunning` where a Turn takes none, `imageTypeNotTaken` for an
 * image no longer of its type, `permissionModeChanged` into a Turn in another or an unknown mode,
 * `backgroundTasksRunning` where a task's stream cannot take the Turn, `hostStopping` as it stops.
 */
export const SendRefusal = Schema.Literals([
  "itemIdInvalid",
  "noHarness",
  "sessionNotFound",
  "requestOpen",
  "turnRunning",
  "slashCommandWhileTurnRuns",
  "permissionModeChanged",
  "itemIdTaken",
  "imagesNotTaken",
  "imageNotFound",
  "imageTypeNotTaken",
  "imageTooLarge",
  "tooManyImages",
  "imagesTooLarge",
  "commandHeldBack",
  "backgroundTasksRunning",
  "hostStopping",
]);
export type SendRefusal = typeof SendRefusal.Type;

/**
 * What a message was refused for: the Turn that ran, also in another Permission Mode than the
 * `sessionMode` the Session was set to, the Harness Request that waited, or the stream's open
 * Background Tasks.
 */
export const RefusedFor = Schema.Union([
  Schema.TaggedStruct("Turn", { turnId: TurnId }),
  Schema.TaggedStruct("TurnInAnotherMode", { turnId: TurnId, sessionMode: PermissionMode }),
  Schema.TaggedStruct("Request", { itemId: SessionItemId }),
  Schema.TaggedStruct("BackgroundTasks", { itemIds: Schema.Array(SessionItemId) }),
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
