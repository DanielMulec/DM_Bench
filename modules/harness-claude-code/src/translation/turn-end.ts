import type { HarnessReport } from "@dm-bench/core/host";
import { ConversationGone } from "@dm-bench/core/shapes";
import type { StopReason, TurnUsage } from "@dm-bench/core/shapes";

import type { TurnFailures } from "./turn-failures.ts";
import type { ResultMessage } from "./usage.ts";

export type TurnEnd = Extract<HarnessReport, { readonly _tag: "TurnEnded" }>;

export interface BeforeTheResult {
  readonly stopped: boolean;
  readonly failures: TurnFailures;
  readonly signsInWithAnthropic: boolean;
}

const stopReasonOf = (message: ResultMessage, before: BeforeTheResult): StopReason | null =>
  message.subtype !== "success" && message.startup_failure_reason === "resume_target_not_found"
    ? new ConversationGone({})
    : before.failures.stopReasonAt(message, before.signsInWithAnthropic);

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
    message: named.trim().length > 0 ? named : (before.failures.words ?? message.subtype),
    stopReason: stopReasonOf(message, before),
    usage,
  };
};

export const tiesOf = (message: ResultMessage): ReadonlyArray<string> =>
  message.user_message_uuids ??
  (message.user_message_uuid === undefined ? [] : [message.user_message_uuid]);
