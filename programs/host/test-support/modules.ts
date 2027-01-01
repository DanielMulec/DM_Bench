import type { HarnessAdapter, HarnessReport, HostModule, ItemReported } from "@dm-bench/core/host";
import { agentSdkSearching, claudeCodeAdapter } from "@dm-bench/harness-claude-code/host";
import type { AgentSdk } from "@dm-bench/harness-claude-code/host";
import {
  recordedImages as recordedImagesOf,
  recordedMessages,
  recordedSettings as recordedSettingsOf,
  replayRecording,
} from "@dm-bench/harness-claude-code/recordings";
import type { SessionSettings } from "@dm-bench/core/shapes";
import { Effect, Queue, Stream } from "effect";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const environmentAwayFromTheUsersHarnessFiles = () => {
  const folder = join(tmpdir(), `dm-bench-tests-${randomUUID()}`);
  return {
    CLAUDE_CONFIG_DIR: join(folder, "no-claude-config"),
    CLAUDE_CODE_TMPDIR: join(folder, "no-claude-temporary-files"),
  };
};

const withoutTrust = (module: HostModule): HostModule => {
  const { harnessAdapter } = module;
  return harnessAdapter === undefined
    ? module
    : {
        ...module,
        harnessAdapter: (host) => {
          const { recordTrust: _recorded, ...adapter } = harnessAdapter(host);
          return adapter;
        },
      };
};

const notingReadMessages = (sdk: AgentSdk, read: Array<string>): AgentSdk => ({
  ...sdk,
  query: (params) => {
    async function* noted() {
      for await (const message of params.prompt) {
        read.push(JSON.stringify(message.message.content));
        yield message;
      }
    }
    return sdk.query({ ...params, prompt: noted() });
  },
});

export type UsersOwnCommand = string | { readonly name: string; readonly description: string };

/**
 * The Modules of a test Host whose Harness answers with the recording of that name, and gives
 * the start-up answer of the recording `startUpFrom` where named, which lists, beside the
 * recorded commands, each of `usersOwnCommands`. Each message it reads is noted in `read`, as JSON.
 */
export const replayingHostModules = (
  recording: string,
  usersOwnCommands: ReadonlyArray<UsersOwnCommand> = [],
  startUpFrom?: string,
  read: Array<string> = [],
): ReadonlyArray<HostModule> => {
  const sdk = notingReadMessages(replayRecording(recording), read);
  const answering = startUpFrom === undefined ? sdk.startUp : replayRecording(startUpFrom).startUp;
  const own = usersOwnCommands.map((command) => ({
    ...(typeof command === "string"
      ? { name: command, description: `The user's own ${command}` }
      : command),
    argumentHint: "",
  }));
  const startUp: typeof sdk.startUp = (workingFolder) =>
    Effect.map(answering(workingFolder), (answer) => ({
      ...answer,
      commands: [...(answer.commands ?? []), ...own],
    }));
  const asRecorded = own.length === 0 && startUpFrom === undefined;
  return [withoutTrust(claudeCodeAdapter({ sdk: asRecorded ? sdk : { ...sdk, startUp } }))];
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
      : { id, harnessAdapter: (host) => ({ ...harnessAdapter(host), capabilities: [] }) },
  );

/**
 * The Modules of a test Host whose Harness answers with the recording of that name and stops by
 * itself after each Turn, so that it never reads a message sent into one.
 */
export const stoppingHostModules = (recording: string): ReadonlyArray<HostModule> => [
  withoutTrust(claudeCodeAdapter({ sdk: replayRecording(recording, { endsAtItsEnd: true }) })),
];

const replayingWithStreams = (
  recording: string,
  runTurnOf: (adapter: HarnessAdapter) => HarnessAdapter["runTurn"],
): ReadonlyArray<HostModule> =>
  replayingHostModules(recording).map(({ harnessAdapter, id }) =>
    harnessAdapter === undefined
      ? { id }
      : {
          id,
          harnessAdapter: (host) => {
            const adapter = harnessAdapter(host);
            return { ...adapter, runTurn: runTurnOf(adapter) };
          },
        },
  );

/**
 * The Modules of a test Host whose Harness answers with the recording of that name, and gives up each
 * Harness Request as its answer comes, which never reaches it.
 */
export const hostModulesTakingNoAnswer = (recording: string): ReadonlyArray<HostModule> =>
  replayingWithStreams(recording, (adapter) => (start, inputs) => {
    const givenUp = Effect.runSync(Queue.unbounded<HarnessReport>());
    const asked = new Map<string, ItemReported>();
    const others = Stream.filter(inputs, (input) => {
      const request = input._tag === "AnswerRequest" ? asked.get(input.request) : undefined;
      if (request !== undefined) {
        Queue.offerUnsafe(givenUp, { ...request, closing: "interrupted" });
      }
      return input._tag !== "AnswerRequest";
    });
    const stream = adapter.runTurn(start, others);
    const noted = Stream.tap(stream.reports, (report) =>
      Effect.sync(() => {
        if (report._tag === "ItemReported" && report.closing === null) {
          asked.set(report.id, report);
        }
      }),
    );
    const reports = Stream.merge(noted, Stream.fromQueue(givenUp), { haltStrategy: "left" });
    return { ...stream, reports };
  });

/**
 * The Modules of a test Host whose Harness answers with the recording of that name, and takes each
 * answer to a Harness Request without a word that it did.
 */
export const hostModulesConfirmingNoAnswer = (recording: string): ReadonlyArray<HostModule> =>
  replayingWithStreams(recording, (adapter) => (start, inputs) => {
    const stream = adapter.runTurn(start, inputs);
    const reports = Stream.filter(
      stream.reports,
      (report) =>
        report._tag !== "ItemReported" ||
        report.content._tag !== "HarnessRequest" ||
        report.closing === null,
    );
    return { ...stream, reports };
  });

/**
 * The Modules of a test Host whose Harness is not installed: the real Harness Adapter finds
 * no `claude` on a search path that names no folder, and starts nothing.
 */
export const missingHarnessModules = (): ReadonlyArray<HostModule> => [
  withoutTrust(claudeCodeAdapter({ sdk: agentSdkSearching(() => "") })),
];

export const plainTextAnswer = "plain-text-answer";

export { recordedMessages } from "@dm-bench/harness-claude-code/recordings";

/** What a Session is set to for the recording to play, as it was when the recording was made. */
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

/** The environment under which the Host program's Harness keeps its own files in `folder`. */
export const harnessFilesIn = (folder: string): Readonly<Record<string, string>> => ({
  CLAUDE_CONFIG_DIR: folder,
  CLAUDE_CODE_TMPDIR: folder,
});

export {
  HarnessFiles,
  harnessFilesNow,
  newHarnessFiles,
  newHarnessFilesOf,
  removeNewHarnessFilesOf,
} from "@dm-bench/harness-claude-code/leftovers";
