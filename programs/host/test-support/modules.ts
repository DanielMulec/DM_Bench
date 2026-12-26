/**
 * The list that registers the Modules of the Hosts that tests run against: the Harness
 * Adapter plays a recording of the real Harness where its SDK would deliver the messages.
 */
import type { HostModule } from "@dm-bench/core/host";
import { claudeCodeAdapter } from "@dm-bench/harness-claude-code/host";
import { readRecording, replayRecording } from "@dm-bench/harness-claude-code/recordings";

/** The Modules of a test Host whose Harness answers with the recording of that name. */
export const replayingHostModules = (recording: string): ReadonlyArray<HostModule> => [
  claudeCodeAdapter({ sdk: replayRecording(recording) }),
];

/** The recording of a plain text answer in Markdown. */
export const plainTextAnswer = "plain-text-answer";

/** The message the user sent in the recording, which a test sends to play it. */
export const recordedMessage = (recording: string): string => {
  const content = readRecording(recording).flatMap((entry) =>
    "in" in entry ? [entry.in.message.content] : [],
  )[0];
  return typeof content === "string" ? content : "";
};
