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
 * Why a message was not taken: its id is no UUID, no Harness is there, there is no such
 * Session, a Harness Request waits for its answer in the Session, a Turn is running in the
 * Session and the Harness takes no message while one runs, a Turn is running and the message
 * starts with a Slash Command, or the Session already holds a Session Item with its
 * id; or for its images: the Harness takes none, an id names no image the Host stored, an
 * image's bytes are no longer of the type it was stored as, an image passes 10 MiB, the
 * message has more than 20, or they pass 80 MiB together; or it starts with a command DM Bench
 * holds back (`heldBackCommandOf`).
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

/**
 * Why an answer was not taken: there is no such Session, the Session Item named is no Harness
 * Request of the Session, the request is no longer open, it does not offer that answer, or no
 * Turn waits on it.
 */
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
 * Why a change of what a Session is set to was not taken: there is no such Session, a Turn
 * is running in it, the Harness Adapter does not declare the value, or a Background Task of it
 * is open, while which its Harness Options cannot be changed.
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

/** Why a rename was not taken: the title is empty once its whitespace is collapsed, or there is no such Session. */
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
