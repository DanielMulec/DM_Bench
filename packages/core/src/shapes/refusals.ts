import { Schema } from "effect";
import { ProjectId, SessionId } from "./ids.ts";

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
 * Why a message was not taken: `turnRunning` only where a Turn takes no message, `imageTypeNotTaken`
 * for an image no longer of its stored type, `permissionModeChanged` into a Turn begun in another
 * Permission Mode, `backgroundTasksRunning` for a stream with an open Background Task that cannot.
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

export class SendRefused extends Schema.TaggedError<
  SendRefused,
  { readonly brand: unique symbol }
>()("SendRefused", {
  reason: SendRefusal,
  message: Schema.String,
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
