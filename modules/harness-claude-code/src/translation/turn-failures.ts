import { NotSignedIn, UsageLimit } from "@dm-bench/core/shapes";
import type { StopReason } from "@dm-bench/core/shapes";
import { DateTime, Option, Schema } from "effect";

import type { AssistantMessage } from "./assistant-blocks.ts";
import { isMendedByASignIn, toldFailure } from "./sign-in-failure.ts";
import type { ToldFailure } from "./sign-in-failure.ts";
import type { ResultMessage } from "./usage.ts";

const decodeLimit = Schema.decodeUnknownOption(
  Schema.Struct({
    status: Schema.Literals(["allowed", "allowed_warning", "rejected"]),
    rateLimitType: Schema.optional(Schema.String),
    resetsAt: Schema.optional(Schema.Finite),
    overageStatus: Schema.optional(Schema.String),
    isUsingOverage: Schema.optional(Schema.Boolean),
    overageInUse: Schema.optional(Schema.Boolean),
  }),
);
type Limit = Option.Option.Value<ReturnType<typeof decodeLimit>>;

const limitOfNoName = "unnamed";

const isCoveredByExtraUsage = (limit: Limit): boolean =>
  limit.overageStatus === "allowed" ||
  limit.overageStatus === "allowed_warning" ||
  limit.isUsingOverage === true ||
  limit.overageInUse === true;

const endsOfALimit: ReadonlySet<ResultMessage["terminal_reason"]> = new Set([
  undefined,
  "api_error",
  "blocking_limit",
]);

const canBeALimit = (result: ResultMessage): boolean => {
  const status = result.subtype === "success" ? (result.api_error_status ?? null) : null;
  return (status === null || status === 429) && endsOfALimit.has(result.terminal_reason);
};

export class TurnFailures {
  #words: string | null = null;
  #signInFailure: ToldFailure | null = null;
  readonly #resetByRejectedLimit = new Map<string, DateTime.Utc>();

  /** The words of the error message Claude Code made up last. */
  get words(): string | null {
    return this.#words;
  }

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
    const name = limit.rateLimitType ?? limitOfNoName;
    if (limit.status !== "rejected" || isCoveredByExtraUsage(limit)) {
      this.#resetByRejectedLimit.delete(name);
      return;
    }
    const resetsAt = Option.flatMap(Option.fromUndefinedOr(limit.resetsAt), (seconds) =>
      DateTime.make(seconds * 1000),
    );
    if (Option.isSome(resetsAt)) {
      this.#resetByRejectedLimit.set(name, resetsAt.value);
    }
  }

  /**
   * What stopped the Turn that `result` ends as failed, where the interface has a notice for it. Of
   * several limits that stand, the one that resets last.
   */
  stopReasonAt(result: ResultMessage, signsInWithAnthropic: boolean): StopReason | null {
    if (this.#signInFailure !== null) {
      const told = [
        this.#signInFailure,
        toldFailure(result, result.subtype === "success" ? result.result : ""),
      ];
      return isMendedByASignIn(told, signsInWithAnthropic) ? new NotSignedIn({}) : null;
    }
    const resets = [...this.#resetByRejectedLimit.values()];
    const [first, ...others] = resets;
    return first === undefined || !canBeALimit(result)
      ? null
      : new UsageLimit({ resetsAt: others.reduce(DateTime.max, first) });
  }
}
