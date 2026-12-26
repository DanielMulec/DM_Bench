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

/** The recording of two Turns in one Session, the second remembering the first. */
export const secondTurn = "second-turn";

/** The recording of a Turn that fails because the Harness is not signed in. */
export const failingTurn = "failing-turn";

/** The messages the user sent in the recording, one per Turn, which a test sends to play it. */
export const recordedMessages = (recording: string): ReadonlyArray<string> =>
  readRecording(recording).flatMap((entry) =>
    "in" in entry && typeof entry.in.message.content === "string" ? [entry.in.message.content] : [],
  );

/** The message the user sent in the recording's first Turn. */
export const recordedMessage = (recording: string): string => recordedMessages(recording)[0] ?? "";
