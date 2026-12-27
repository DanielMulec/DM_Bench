import {
  AskedQuestion,
  Permission,
  PermissionAnswer,
  PlanAnswer,
  PlanApproval,
  Question,
  QuestionAnswers,
  QuestionOption,
} from "@dm-bench/core/shapes";
import type { RequestAnswer, SessionItemId } from "@dm-bench/core/shapes";
import { Option, Schema } from "effect";

/** What Claude Code tells when it asks whether a tool may run, as far as a request shows it. */
export interface ToolAsk {
  readonly tool: string;
  /** The input of the tool call, as Claude Code gives it. */
  readonly input: unknown;
  readonly toolUseID: string;
  /** Claude Code's own id of the ask. */
  readonly requestId?: string | undefined;
  /** Claude Code's own sentence for what it asks. */
  readonly title?: string | undefined;
  /** Claude Code's own reason for asking. */
  readonly decisionReason?: string | undefined;
  /** The path that made Claude Code ask. */
  readonly blockedPath?: string | undefined;
}

/** What a Harness Request asks, by variant, before the user answered. */
export type AskedRequest = Permission | Question | PlanApproval;

const distinct = (texts: ReadonlyArray<string>): boolean => new Set(texts).size === texts.length;

const decodeAskUserQuestionInput = Schema.decodeUnknownOption(
  Schema.Struct({
    questions: Schema.NonEmptyArray(
      Schema.Struct({
        question: Schema.String,
        header: Schema.String,
        options: Schema.NonEmptyArray(
          Schema.Struct({ label: Schema.String, description: Schema.String }),
        ).check(
          Schema.makeFilter(
            (options) =>
              distinct(options.map((option) => option.label)) || "two options share a label",
          ),
        ),
        multiSelect: Schema.optionalKey(Schema.Boolean),
      }),
    ).check(
      Schema.makeFilter(
        (questions) =>
          distinct(questions.map((asked) => asked.question)) || "two questions share a text",
      ),
    ),
  }),
);

const decodeExitPlanModeInput = Schema.decodeUnknownOption(Schema.Struct({ plan: Schema.String }));

/**
 * The question or plan approval that Claude Code's ask about a tool is, when it is one: its
 * tool for presenting a plan, which shows no plan when its input holds none, and its tool for
 * asking the user, with an input of the form it has. Every other ask, and a question that
 * cannot be shown and answered, is a permission, which the user allows or denies. Claude Code
 * takes the answers to a question under each question's text, and names an option by its
 * label, so a question whose texts or labels repeat cannot be answered.
 */
export const userRequestOf = (
  ask: ToolAsk,
  toolCall: SessionItemId,
): Question | PlanApproval | null => {
  switch (ask.tool) {
    case "AskUserQuestion":
      return Option.match(decodeAskUserQuestionInput(ask.input), {
        onNone: () => null,
        onSome: ({ questions }) =>
          new Question({
            questions: questions.map(
              (asked) =>
                new AskedQuestion({
                  text: asked.question,
                  header: asked.header,
                  options: asked.options.map((option) => new QuestionOption(option)),
                  multiSelect: asked.multiSelect ?? false,
                }),
            ),
            toolCall,
            answer: null,
          }),
      });
    case "ExitPlanMode":
      return new PlanApproval({
        plan: Option.match(decodeExitPlanModeInput(ask.input), {
          onNone: () => "",
          onSome: ({ plan }) => plan,
        }),
        toolCall,
        answer: null,
      });
    default:
      return null;
  }
};

/**
 * The request with the user's answer recorded in it, or with none when Claude Code no longer
 * waited for one; an answer the request does not offer is none.
 */
export const answeredRequest = (
  request: AskedRequest,
  answer: RequestAnswer | null,
): AskedRequest => {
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
        answer: Schema.is(PermissionAnswer)(answer) ? answer : null,
      });
    }
    case "Question":
      return new Question({
        questions: request.questions,
        toolCall: request.toolCall,
        answer: Schema.is(QuestionAnswers)(answer) ? answer : null,
      });
    case "PlanApproval":
      return new PlanApproval({
        plan: request.plan,
        toolCall: request.toolCall,
        answer: Schema.is(PlanAnswer)(answer) ? answer : null,
      });
  }
};

const fieldsThatSayWhatWasAsked = [
  "command",
  "file_path",
  "notebook_path",
  "path",
  "pattern",
  "url",
  "query",
  "description",
];

const firstTextIn = (value: unknown): string | undefined => {
  if (typeof value === "string") {
    return value;
  }
  const inner =
    typeof value === "object" && value !== null
      ? Array.isArray(value)
        ? (value as ReadonlyArray<unknown>)
        : Object.values(value)
      : [];
  for (const entry of inner) {
    const found = firstTextIn(entry);
    if (found !== undefined) {
      return found;
    }
  }
  return undefined;
};

/**
 * What a tool was asked, in a few words: the field of its input that tells most; nothing for an
 * input with no entries, as EnterPlanMode's.
 */
export const askedOf = (input: unknown): string => {
  if (typeof input !== "object" || input === null || Object.keys(input).length === 0) {
    return "";
  }
  const fields = new Map<string, unknown>(Object.entries(input));
  const summary = fieldsThatSayWhatWasAsked
    .map((name) => fields.get(name))
    .find((value) => typeof value === "string");
  return typeof summary === "string" ? summary : (firstTextIn(input) ?? JSON.stringify(input));
};

/** Claude Code's own words, or null when it gave none. */
export const presentOrNull = (text: unknown): string | null =>
  typeof text === "string" && text.trim().length > 0 ? text : null;
