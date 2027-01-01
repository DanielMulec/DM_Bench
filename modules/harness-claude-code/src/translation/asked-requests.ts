import { AskedQuestion, PlanApproval, Question, QuestionOption } from "@dm-bench/core/shapes";
import type { Permission, SessionItemId } from "@dm-bench/core/shapes";
import { Option, Schema } from "effect";

export interface ToolAsk {
  readonly tool: string;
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
  readonly standingRuleAllowed: boolean;
}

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

export const presentOrNull = (text: unknown): string | null =>
  typeof text === "string" && text.trim().length > 0 ? text : null;
