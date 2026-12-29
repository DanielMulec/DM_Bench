import type { PermissionResult, SDKMessage } from "@anthropic-ai/claude-agent-sdk";

import { isDeepStrictEqual } from "node:util";

import { isMessage } from "./format.ts";
import type { Call } from "./format.ts";

/** The message with each recorded text replaced by the one played now. */
export const withReplaced = (
  message: SDKMessage,
  nowByRecorded: ReadonlyMap<string, string>,
): SDKMessage => {
  let text = JSON.stringify(message);
  for (const [recorded, now] of nowByRecorded) {
    text = text.replaceAll(JSON.stringify(recorded).slice(1, -1), JSON.stringify(now).slice(1, -1));
  }
  const parsed: unknown = JSON.parse(text);
  return isMessage(parsed) ? parsed : message;
};

/** The words of a denial, as a playback replaces the recorded ones with the test's. */
export const answerText = (answer: PermissionResult | null): string | undefined =>
  answer?.behavior === "deny" ? answer.message : undefined;

const questionAnswersJson = (answer: PermissionResult | null): string =>
  JSON.stringify((answer?.behavior === "allow" ? answer.updatedInput?.["answers"] : null) ?? null);

const updatedPermissionsOf = (answer: PermissionResult | null) =>
  (answer?.behavior === "allow" ? answer.updatedPermissions : null) ?? null;

/** Why an answer is not the one the recording was given, or undefined when it is. */
export const whyUnlikeRecorded = (
  tool: string,
  recorded: PermissionResult | null,
  given: PermissionResult | null,
): string | undefined => {
  if (given?.behavior !== recorded?.behavior) {
    return `The recording was answered ${recorded?.behavior ?? "nothing"} on ${tool} and is answered ${given?.behavior ?? "nothing"}.`;
  }
  if (tool === "AskUserQuestion") {
    const [then, now] = [questionAnswersJson(recorded), questionAnswersJson(given)];
    if (then !== now) {
      return `The recording was given the answers ${then} on ${tool} and is given ${now}.`;
    }
  }
  const [rulesThen, rulesNow] = [updatedPermissionsOf(recorded), updatedPermissionsOf(given)];
  return isDeepStrictEqual(rulesThen, rulesNow)
    ? undefined
    : `The recording was handed the permissions ${JSON.stringify(rulesThen)} on ${tool} and is handed ${JSON.stringify(rulesNow)}.`;
};

export const callText = (call: Call): string => JSON.stringify(call);
