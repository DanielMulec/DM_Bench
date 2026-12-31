import { Effect, Schema } from "effect";
import { SessionItemId } from "./ids.ts";
import { PermissionAnswer, PlanAnswer, QuestionAnswers } from "./answers.ts";
import type { RequestAnswer } from "./answers.ts";

export class ChangedLine extends Schema.Class<ChangedLine, { readonly brand: unique symbol }>(
  "ChangedLine",
)({
  sign: Schema.Literals([" ", "+", "-"]),
  /** The line's text, without its end of line. */
  text: Schema.String.check(
    Schema.makeFilter((line: string) => !line.includes("\n") || "a line holds no end of line"),
  ),
}) {}

const LineNumber = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

const LineCount = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

/**
 * One run of lines of a change to a file, with the number of its first line in the file before
 * the change and after it, counted from 1, where 0 stands before the first line, as a new file
 * starts; null when the Harness Adapter does not know where in the file the run is.
 */
export class ChangeHunk extends Schema.Class<ChangeHunk, { readonly brand: unique symbol }>(
  "ChangeHunk",
)({
  oldStart: Schema.NullOr(LineNumber),
  newStart: Schema.NullOr(LineNumber),
  lines: Schema.Array(ChangedLine),
}) {}

/** The change a tool call will make to one file, as runs of lines. */
export class FileChange extends Schema.Class<FileChange, { readonly brand: unique symbol }>(
  "FileChange",
)({
  /** As the tool call names it. */
  path: Schema.String,
  hunks: Schema.Array(ChangeHunk),
  added: LineCount,
  removed: LineCount,
  /** Lines were left off after the last run. */
  cut: Schema.Boolean,
  /** The change is made wherever its old lines stand in the file, of which the runs show one. */
  everyOccurrence: Schema.Boolean,
}) {}

/**
 * A Harness Request's permission variant: the Harness asks whether a tool call may run. It
 * offers Allow and Deny, and Allow for this Session where `offersAllowForSession`.
 */
export class Permission extends Schema.TaggedClass<Permission, { readonly brand: unique symbol }>()(
  "Permission",
  {
    /** The tool's name, as the Harness names it. */
    tool: Schema.String,
    /** What the tool was asked, in a few words, as on its tool call. */
    asked: Schema.String,
    /**
     * What the tool call will do, as the Harness gave it, such as the content a file write puts
     * in the file or a command in full, cut short with a mark when it is long; null when the
     * Harness Adapter has nothing to show for the tool.
     */
    detail: Schema.NullOr(Schema.String).pipe(
      Schema.withDecodingDefaultKey(Effect.succeed(null)),
      Schema.withConstructorDefault(Effect.succeed(null)),
    ),
    /**
     * The change the tool call will make to a file, line by line, cut short when long, when the
     * tool writes or edits one file; null otherwise.
     */
    change: Schema.NullOr(FileChange).pipe(
      Schema.withDecodingDefaultKey(Effect.succeed(null)),
      Schema.withConstructorDefault(Effect.succeed(null)),
    ),
    /** The Session Item of the tool call the request is about. */
    toolCall: SessionItemId,
    /** The Harness's own sentence for what it asks, when it gives one. */
    sentence: Schema.NullOr(Schema.String),
    /** The Harness's own reason for asking, when it gives one. */
    reason: Schema.NullOr(Schema.String),
    /** The path that made the Harness ask, when it names one. */
    blockedPath: Schema.NullOr(Schema.String),
    offersAllowForSession: Schema.Boolean.pipe(
      Schema.withDecodingDefaultKey(Effect.succeed(false)),
    ),
    /** The user's answer, once given. */
    answer: Schema.NullOr(PermissionAnswer),
  },
) {}

export class QuestionOption extends Schema.Class<QuestionOption, { readonly brand: unique symbol }>(
  "QuestionOption",
)({
  label: Schema.String,
  description: Schema.String,
}) {}

/** One question of a question request, in the Harness's own words. */
export class AskedQuestion extends Schema.Class<AskedQuestion, { readonly brand: unique symbol }>(
  "AskedQuestion",
)({
  text: Schema.String,
  header: Schema.String,
  options: Schema.Array(QuestionOption),
  /** Whether several options may be picked. */
  multiSelect: Schema.Boolean,
}) {}

/**
 * A Harness Request's question variant: the Harness asks the user one or more questions. It
 * offers one answer for every question: one option, several where the question allows them,
 * or the user's own text.
 */
export class Question extends Schema.TaggedClass<Question, { readonly brand: unique symbol }>()(
  "Question",
  {
    questions: Schema.Array(AskedQuestion),
    /** The Session Item of the Harness's tool call that asks. */
    toolCall: SessionItemId,
    /** The user's answers, once given. */
    answer: Schema.NullOr(QuestionAnswers),
  },
) {}

/**
 * A Harness Request's plan approval variant: the Harness presents a plan before it changes
 * anything. It offers Approve and Keep planning.
 */
export class PlanApproval extends Schema.TaggedClass<
  PlanApproval,
  { readonly brand: unique symbol }
>()("PlanApproval", {
  /** The plan, in Markdown; empty when the Harness presented none. */
  plan: Schema.String,
  /** The Session Item of the Harness's tool call that presents the plan. */
  toolCall: SessionItemId,
  /** The user's answer, once given. */
  answer: Schema.NullOr(PlanAnswer),
}) {}

/**
 * Something the Harness waits on until the user answers it: completed with the answer, interrupted when
 * its Turn ended first, cancelled when DM Bench closed it at its next start. That start leaves a question
 * open, for which no Harness waits any more, until its answer completes it or a Stop cancels it.
 */
export class HarnessRequest extends Schema.TaggedClass<
  HarnessRequest,
  { readonly brand: unique symbol }
>()("HarnessRequest", {
  request: Schema.Union([Permission, Question, PlanApproval]),
}) {}

const isAnswerOf = {
  Permission: Schema.is(PermissionAnswer),
  Question: Schema.is(QuestionAnswers),
  PlanApproval: Schema.is(PlanAnswer),
};

/**
 * Whether the variant of a Harness Request takes an answer of that kind. Whether the answers fit a
 * question's questions is checked beside it.
 */
export const takesKindOf = (request: HarnessRequest["request"], answer: RequestAnswer): boolean =>
  isAnswerOf[request._tag](answer) &&
  (answer._tag !== "AllowForSession" ||
    (request._tag === "Permission" && request.offersAllowForSession));

/**
 * The request with the user's answer recorded in it, or with none when the Harness no longer waited
 * for one; an answer of a kind the request does not take is none.
 */
export const answeredRequest = (
  request: HarnessRequest["request"],
  answer: RequestAnswer | null,
): HarnessRequest["request"] => {
  switch (request._tag) {
    case "Permission": {
      const { asked, blockedPath, change, detail, reason, sentence, tool, toolCall } = request;
      return new Permission({
        tool,
        asked,
        detail,
        change,
        toolCall,
        sentence,
        reason,
        blockedPath,
        offersAllowForSession: request.offersAllowForSession,
        answer: isAnswerOf.Permission(answer) ? answer : null,
      });
    }
    case "Question":
      return new Question({
        questions: request.questions,
        toolCall: request.toolCall,
        answer: isAnswerOf.Question(answer) ? answer : null,
      });
    case "PlanApproval":
      return new PlanApproval({
        plan: request.plan,
        toolCall: request.toolCall,
        answer: isAnswerOf.PlanApproval(answer) ? answer : null,
      });
  }
};
