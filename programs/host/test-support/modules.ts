/**
 * The list that registers the Modules of the Hosts that tests run against: the Harness
 * Adapter plays a recording of the real Harness where its SDK would deliver the messages, or
 * finds its Harness missing.
 */
import type { HostModule } from "@dm-bench/core/host";
import { agentSdkSearching, claudeCodeAdapter } from "@dm-bench/harness-claude-code/host";
import {
  recordedImages as recordedImagesOf,
  recordedMessages,
  recordedSettings as recordedSettingsOf,
  replayRecording,
} from "@dm-bench/harness-claude-code/recordings";
import type { SessionSettings } from "@dm-bench/core/shapes";
import { Effect } from "effect";

/** A command of the user's own: its name, or its name and description. */
export type UsersOwnCommand = string | { readonly name: string; readonly description: string };

/**
 * The Modules of a test Host whose Harness answers with the recording of that name, and whose
 * start-up answer without a message lists, beside the recorded commands, a command of the
 * user's own for each of `usersOwnCommands`: under that name, or with that name and
 * description.
 */
export const replayingHostModules = (
  recording: string,
  usersOwnCommands: ReadonlyArray<UsersOwnCommand> = [],
): ReadonlyArray<HostModule> => {
  const sdk = replayRecording(recording);
  const own = usersOwnCommands.map((command) => ({
    ...(typeof command === "string"
      ? { name: command, description: `The user's own ${command}` }
      : command),
    argumentHint: "",
  }));
  const startUp: typeof sdk.startUp = (workingFolder) =>
    Effect.map(sdk.startUp(workingFolder), (answer) => ({
      ...answer,
      commands: [...(answer.commands ?? []), ...own],
    }));
  return [claudeCodeAdapter({ sdk: own.length === 0 ? sdk : { ...sdk, startUp } })];
};

/**
 * The Modules of a test Host whose Harness answers with the recording of that name, and whose
 * Harness Adapter declares no Capability, as one whose Harness takes no message while a Turn
 * runs.
 */
export const replayingHostModulesWithoutCapabilities = (
  recording: string,
): ReadonlyArray<HostModule> =>
  replayingHostModules(recording).map(({ harnessAdapter, id }) =>
    harnessAdapter === undefined
      ? { id }
      : { id, harnessAdapter: { ...harnessAdapter, capabilities: [] } },
  );

/**
 * The Modules of a test Host whose Harness is not installed: the real Harness Adapter finds
 * no `claude` on a search path that names no folder, and starts nothing.
 */
export const missingHarnessModules = (): ReadonlyArray<HostModule> => [
  claudeCodeAdapter({ sdk: agentSdkSearching(() => "") }),
];

/** The recording of a plain text answer in Markdown. */
export const plainTextAnswer = "plain-text-answer";

/** The messages the user sent in the recording, one per Turn, which a test sends to play it. */
export { recordedMessages } from "@dm-bench/harness-claude-code/recordings";

/**
 * What a Session is set to for the recording to play: the mode it was made in, and the picks
 * of Harness Options it was made with.
 */
export const recordedSettings = (
  recording: string,
): Pick<SessionSettings, "permissionMode" | "plan" | "picks"> => {
  const { permissionMode, picks, plan } = recordedSettingsOf(recording);
  return { permissionMode, plan, picks };
};

/**
 * The images of the recording's first message that has any, as a message sent into a running
 * Turn can be: each one's type and its bytes in base64.
 */
export const recordedImages = (
  recording: string,
): ReadonlyArray<{ readonly type: string; readonly base64: string }> =>
  recordedImagesOf(recording).find((images) => images.length > 0) ?? [];

/** The message the user sent in the recording's first Turn. */
export const recordedMessage = (recording: string): string => recordedMessages(recording)[0] ?? "";
