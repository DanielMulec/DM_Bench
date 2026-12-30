import type { HarnessReport } from "@dm-bench/core/host";
import { ConversationGone, NotSignedIn, UsageLimit } from "@dm-bench/core/shapes";
import type { StopReason, TurnUsage } from "@dm-bench/core/shapes";
import type { DateTime } from "effect";

import type { ResultMessage } from "./usage.ts";

export type TurnEnd = Extract<HarnessReport, { readonly _tag: "TurnEnded" }>;

/** What Claude Code's messages before a result told of the end it is. */
export interface BeforeTheResult {
  readonly stopped: boolean;
  /** The words of the error message Claude Code made up last. */
  readonly madeUpErrorWords: string | null;
  readonly signInFailed: boolean;
  readonly rejectedLimitResetsAt: DateTime.Utc | null;
}

const stopReasonOf = (message: ResultMessage, before: BeforeTheResult): StopReason | null => {
  if (
    message.subtype !== "success" &&
    message.startup_failure_reason === "resume_target_not_found"
  ) {
    return new ConversationGone({});
  }
  if (before.signInFailed) {
    return new NotSignedIn({});
  }
  return before.rejectedLimitResetsAt === null
    ? null
    : new UsageLimit({ resetsAt: before.rejectedLimitResetsAt });
};

/** The end of a Turn that a result of Claude Code's is. */
export const turnEndOf = (
  message: ResultMessage,
  before: BeforeTheResult,
  usage: TurnUsage,
): TurnEnd => {
  if (before.stopped) {
    return { _tag: "TurnEnded", reason: "interrupted", message: null, stopReason: null, usage };
  }
  if (message.subtype === "success" && !message.is_error) {
    return { _tag: "TurnEnded", reason: "completed", message: null, stopReason: null, usage };
  }
  const named = message.subtype === "success" ? message.result : message.errors.join("\n");
  return {
    _tag: "TurnEnded",
    reason: "failed",
    message: named.trim().length > 0 ? named : (before.madeUpErrorWords ?? message.subtype),
    stopReason: stopReasonOf(message, before),
    usage,
  };
};

/** The ids of the user's messages that Claude Code ties the result to. */
export const tiesOf = (message: ResultMessage): ReadonlyArray<string> =>
  message.user_message_uuids ??
  (message.user_message_uuid === undefined ? [] : [message.user_message_uuid]);
