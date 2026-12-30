import { TurnUsage } from "./shapes.ts";

export const usageOfBothEnds = (
  before: TurnUsage | null,
  after: TurnUsage | null,
): TurnUsage | null =>
  before === null || after === null
    ? (after ?? before)
    : new TurnUsage({
        inputTokens: before.inputTokens + after.inputTokens,
        outputTokens: before.outputTokens + after.outputTokens,
        cacheReadTokens: before.cacheReadTokens + after.cacheReadTokens,
        cacheWriteTokens: before.cacheWriteTokens + after.cacheWriteTokens,
        models: [...new Set([...before.models, ...after.models])],
        otherTokens:
          before.otherTokens === null || after.otherTokens === null
            ? null
            : before.otherTokens + after.otherTokens,
      });
