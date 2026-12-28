import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { TurnUsage } from "@dm-bench/core/shapes";

export type ResultMessage = Extract<SDKMessage, { type: "result" }>;

/**
 * The name Claude Code gives as the Model of what a command prints, which no Model wrote
 * (`slash-context.jsonl`): it is never one of a Turn's Models.
 */
export const standInModel = "<synthetic>";

interface ModelTokens {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadInputTokens: number;
  readonly cacheCreationInputTokens: number;
}

const isModelTokens = (value: unknown): value is ModelTokens =>
  typeof value === "object" &&
  value !== null &&
  "inputTokens" in value &&
  typeof value.inputTokens === "number" &&
  "outputTokens" in value &&
  typeof value.outputTokens === "number" &&
  "cacheReadInputTokens" in value &&
  typeof value.cacheReadInputTokens === "number" &&
  "cacheCreationInputTokens" in value &&
  typeof value.cacheCreationInputTokens === "number";

const modelsOf = (
  message: ResultMessage,
  carriesEarlierWork: boolean,
): ReadonlyArray<readonly [string, ModelTokens]> | null => {
  const sinceLast: unknown =
    "model_usage_since_last_result" in message ? message.model_usage_since_last_result : null;
  const perModel: object | null =
    typeof sinceLast === "object" && sinceLast !== null
      ? sinceLast
      : carriesEarlierWork
        ? null
        : message.modelUsage;
  return perModel === null
    ? null
    : Object.entries(perModel).flatMap(([model, tokens]: [string, unknown]) =>
        isModelTokens(tokens) && model !== standInModel ? [[model, tokens] as const] : [],
      );
};

const sumOf = (tokens: ModelTokens): number =>
  tokens.inputTokens +
  tokens.outputTokens +
  tokens.cacheReadInputTokens +
  tokens.cacheCreationInputTokens;

/**
 * The usage totals of a result (ADR 0026): the main agent's tokens as Claude Code counts them
 * for its main loop, the Models that worked, and the tokens of everything else they did.
 * `modelUsage` counts from the conversation's start, so when `carriesEarlierWork` (a resumed
 * conversation, or a result after the first) only the figures since the last result tell this
 * result's own. When Claude Code gives no such figures, the Models are those that answered in
 * it, `answeredBy`, and the other work is unknown.
 */
export const usageOf = (
  message: ResultMessage,
  carriesEarlierWork: boolean,
  answeredBy: ReadonlySet<string>,
): TurnUsage => {
  const main: ModelTokens = {
    inputTokens: message.usage.input_tokens,
    outputTokens: message.usage.output_tokens,
    cacheReadInputTokens: message.usage.cache_read_input_tokens,
    cacheCreationInputTokens: message.usage.cache_creation_input_tokens,
  };
  const models = modelsOf(message, carriesEarlierWork);
  const all = models?.reduce((total, [, tokens]) => total + sumOf(tokens), 0) ?? null;
  return new TurnUsage({
    inputTokens: main.inputTokens,
    outputTokens: main.outputTokens,
    cacheReadTokens: main.cacheReadInputTokens,
    cacheWriteTokens: main.cacheCreationInputTokens,
    models: models?.map(([model]) => model) ?? [...answeredBy],
    otherTokens: all === null ? null : Math.max(0, all - sumOf(main)),
  });
};
