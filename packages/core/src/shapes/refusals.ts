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
 * Why a message was not taken. `turnRunning` is only for a Harness that takes no message while
 * a Turn runs, `itemIdInvalid` for an id that is no UUID, and `imageTypeNotTaken` for an image
 * whose bytes are no longer of the type it was stored as.
 */
export const SendRefusal = Schema.Literals([
  "itemIdInvalid",
  "noHarness",
  "sessionNotFound",
  "requestOpen",
  "turnRunning",
  "slashCommandWhileTurnRuns",
  "itemIdTaken",
  "imagesNotTaken",
  "imageNotFound",
  "imageTypeNotTaken",
  "imageTooLarge",
  "tooManyImages",
  "imagesTooLarge",
  "commandHeldBack",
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
 * does not declare the value; `backgroundTasksRunning`: a Background Task of the Session is
 * open, while which its Harness Options cannot be changed.
 */
export const SettingsRefusal = Schema.Literals([
  "sessionNotFound",
  "turnRunning",
  "notDeclared",
  "backgroundTasksRunning",
]);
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
