import { NotSignedIn, UsageLimit } from "@dm-bench/core/shapes";
import type { StopReason } from "@dm-bench/core/shapes";
import { DateTime, Option, Schema } from "effect";

import type { AssistantMessage } from "./assistant-blocks.ts";
import { tellOnlyOfAFailedSignIn, isMendedByASignIn, toldFailure } from "./sign-in-failure.ts";
import type { ToldFailure } from "./sign-in-failure.ts";
import type { ResultMessage } from "./usage.ts";

const decodeLimit = Schema.decodeUnknownOption(
  Schema.Struct({
    status: Schema.Literals(["allowed", "allowed_warning", "rejected"]),
    rateLimitType: Schema.optional(Schema.String),
    resetsAt: Schema.optional(Schema.NullOr(Schema.Finite)),
    overageStatus: Schema.optional(Schema.String),
    isUsingOverage: Schema.optional(Schema.Boolean),
    overageInUse: Schema.optional(Schema.Boolean),
  }),
);
type Limit = Option.Option.Value<ReturnType<typeof decodeLimit>>;

const extraUsageGranted = new Set(["allowed", "allowed_warning"]);

const isCoveredByExtraUsage = ({ isUsingOverage, overageInUse, overageStatus }: Limit): boolean => {
  const isInUse = [isUsingOverage, overageInUse].includes(true);
  return isInUse || (overageStatus !== undefined && extraUsageGranted.has(overageStatus));
};

const endsOfALimit = new Set(["api_error", "blocking_limit"]);

const canBeALimit = (result: ResultMessage): boolean => {
  const status = result.subtype === "success" ? (result.api_error_status ?? null) : null;
  const end = result.terminal_reason ?? null;
  return (status === null || status === 429) && (end === null || endsOfALimit.has(end));
};

const wordsIn = (result: ResultMessage): string =>
  result.subtype === "success" ? result.result : result.errors.join("\n");

// As in Orca, a refusal before the result stays one, and words that say something stay beside the
// verdict they came with; else the result has the last word (#126).
const failedSignIn = (before: ToldFailure, result: ResultMessage, withAnthropic: boolean) => {
  const atTheEnd = toldFailure(result, result.subtype === "success" ? result.result : "");
  const seemedMendable = isMendedByASignIn([before], withAnthropic);
  const isMendable = seemedMendable && isMendedByASignIn([before, atTheEnd], withAnthropic);
  const keepsWords = isMendable === seemedMendable && !tellOnlyOfAFailedSignIn(before.words);
  return {
    words: keepsWords ? before.words : wordsIn(result),
    stopReason: isMendable ? new NotSignedIn({}) : null,
  };
};

interface Failure {
  /** Claude Code's own words, null where it gave none. */
  readonly words: string | null;
  /** What stopped the Turn, where the interface has a notice for it. */
  readonly stopReason: StopReason | null;
}

export class TurnFailures {
  #words: string | null = null;
  #signInFailure: ToldFailure | null = null;
  readonly #resetByRejectedLimit = new Map<string | undefined, DateTime.Utc>();

  turnBegan(): void {
    this.#words = null;
    this.#signInFailure = null;
    this.#resetByRejectedLimit.clear();
  }

  errorMadeUp(message: AssistantMessage): void {
    const texts = message.message.content.flatMap((block) =>
      block.type === "text" ? [block.text] : [],
    );
    const words = texts.join("\n");
    this.#words = texts.length > 0 ? words : this.#words;
    if (message.parent_tool_use_id === null && message.error === "authentication_failed") {
      this.#signInFailure = toldFailure(message, words);
    }
  }

  limitReported(info: unknown): void {
    const limit = Option.getOrUndefined(decodeLimit(info));
    if (limit === undefined) {
      return;
    }
    this.#resetByRejectedLimit.delete(limit.rateLimitType);
    if (limit.status !== "rejected" || isCoveredByExtraUsage(limit)) {
      return;
    }
    const resetsAt = Option.flatMap(Option.fromNullishOr(limit.resetsAt), (seconds) =>
      DateTime.make(seconds * 1000),
    );
    if (Option.isSome(resetsAt)) {
      this.#resetByRejectedLimit.set(limit.rateLimitType, resetsAt.value);
    }
  }

  /** How the Turn failed that `result` ends. */
  failureAt(result: ResultMessage, signsInWithAnthropic: boolean): Failure {
    const { stopReason, words } =
      this.#signInFailure === null
        ? { words: wordsIn(result), stopReason: this.#limitResettingLastAt(result) }
        : failedSignIn(this.#signInFailure, result, signsInWithAnthropic);
    return { words: words.trim() === "" ? this.#words : words, stopReason };
  }

  #limitResettingLastAt(result: ResultMessage): UsageLimit | null {
    const [first, ...others] = this.#resetByRejectedLimit.values();
    return first === undefined || !canBeALimit(result)
      ? null
      : new UsageLimit({ resetsAt: others.reduce(DateTime.max, first) });
  }
}
