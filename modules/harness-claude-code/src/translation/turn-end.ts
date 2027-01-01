import type { HarnessReport } from "@dm-bench/core/host";
import { ConversationGone } from "@dm-bench/core/shapes";
import type { TurnUsage } from "@dm-bench/core/shapes";

import type { TurnFailures } from "./turn-failures.ts";
import type { ResultMessage } from "./usage.ts";

export type TurnEnd = Extract<HarnessReport, { readonly _tag: "TurnEnded" }>;

export interface BeforeTheResult {
  readonly stopped: boolean;
  readonly failures: TurnFailures;
  readonly signsInWithAnthropic: boolean;
}

const isConversationGone = (message: ResultMessage): boolean =>
  message.subtype !== "success" && message.startup_failure_reason === "resume_target_not_found";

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
  const failure = before.failures.failureAt(message, before.signsInWithAnthropic);
  return {
    _tag: "TurnEnded",
    reason: "failed",
    message: failure.words ?? message.subtype,
    stopReason: isConversationGone(message) ? new ConversationGone({}) : failure.stopReason,
    usage,
  };
};

export const tiesOf = (message: ResultMessage): ReadonlyArray<string> =>
  message.user_message_uuids ??
  (message.user_message_uuid === undefined ? [] : [message.user_message_uuid]);
