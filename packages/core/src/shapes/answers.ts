import { Schema } from "effect";

/** An answer to a permission: the Harness runs the tool call with the input it gave. */
export class Allow extends Schema.TaggedClass<Allow, { readonly brand: unique symbol }>()(
  "Allow",
  {},
) {}

/**
 * An answer to a permission that offers it: as Allow, and the Harness takes standing rules for such
 * calls that hold only while its process runs.
 */
export class AllowForSession extends Schema.TaggedClass<
  AllowForSession,
  { readonly brand: unique symbol }
>()("AllowForSession", {}) {}

/**
 * An answer to a permission: the Harness does not run the tool call and is told that the user
 * denied it, with the user's words when there are any.
 */
export class Deny extends Schema.TaggedClass<Deny, { readonly brand: unique symbol }>()("Deny", {
  words: Schema.NullOr(Schema.String),
}) {}

/**
 * An answer to a plan approval: the Harness carries the plan out, in the Session's Permission
 * Mode, and the Session's Plan is turned off.
 */
export class Approve extends Schema.TaggedClass<Approve, { readonly brand: unique symbol }>()(
  "Approve",
  {},
) {}

/**
 * An answer to a plan approval: the Harness does not carry the plan out, stays in its plan
 * mode and plans again, told the user's words when there are any.
 */
export class KeepPlanning extends Schema.TaggedClass<
  KeepPlanning,
  { readonly brand: unique symbol }
>()("KeepPlanning", {
  words: Schema.NullOr(Schema.String),
}) {}

export class PickedOptions extends Schema.TaggedClass<
  PickedOptions,
  { readonly brand: unique symbol }
>()("PickedOptions", {
  labels: Schema.Array(Schema.String),
}) {}

/** The answer to one question: the user's own text, in place of an option. */
export class OwnAnswer extends Schema.TaggedClass<OwnAnswer, { readonly brand: unique symbol }>()(
  "OwnAnswer",
  {
    text: Schema.String,
  },
) {}

export const QuestionAnswer = Schema.Union([PickedOptions, OwnAnswer]);
export type QuestionAnswer = typeof QuestionAnswer.Type;

/**
 * An answer to a question request: one answer for every question it holds, in their order.
 * The Harness goes on with the answers.
 */
export class QuestionAnswers extends Schema.TaggedClass<
  QuestionAnswers,
  { readonly brand: unique symbol }
>()("QuestionAnswers", {
  answers: Schema.Array(QuestionAnswer),
}) {}

export const PermissionAnswer = Schema.Union([Allow, AllowForSession, Deny]);
export type PermissionAnswer = typeof PermissionAnswer.Type;

export const PlanAnswer = Schema.Union([Approve, KeepPlanning]);
export type PlanAnswer = typeof PlanAnswer.Type;

/**
 * An answer a Client gives to a Harness Request. Each variant of a Harness Request offers some
 * of them; the Host refuses one the request does not offer.
 */
export const RequestAnswer = Schema.Union([
  Allow,
  AllowForSession,
  Deny,
  Approve,
  KeepPlanning,
  QuestionAnswers,
]);
export type RequestAnswer = typeof RequestAnswer.Type;
