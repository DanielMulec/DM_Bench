import type { EffortLevel, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { connectToHost } from "@dm-bench/core/client";
import type { HostClient } from "@dm-bench/core/client";
import { startHost } from "@dm-bench/core/host";
import type { RunningHost } from "@dm-bench/core/host";
import { SessionItemId } from "@dm-bench/core/shapes";
import type { SessionId, WholeSession } from "@dm-bench/core/shapes";
import { assert } from "@effect/vitest";
import { Effect, Option, Redacted, Stream } from "effect";
import { TestClock } from "effect/testing";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AgentSdkFailed } from "../agent-sdk.ts";
import { claudeCodeAdapter } from "../host.ts";
import type { AgentSdk } from "../host.ts";
import type { SettableMode } from "../modes.ts";
import { recordedSettings, replayRecording } from "../recordings.ts";
import type { PlaybackOptions } from "../replay/playback.ts";
import { withoutTrust } from "./adapters.ts";

const access = Redacted.make("the-windows-access-for-this-test");
const folder = "/Users/someone/code/app";
const declaringModels = "picked-model";

export const throwawayDataFolder = Effect.acquireRelease(
  Effect.promise(() => mkdtemp(join(tmpdir(), "dm-bench-next-message-test-"))),
  (folder) => Effect.promise(() => rm(folder, { recursive: true, force: true })),
);

export const hostOn = (dataFolder: string, sdk: AgentSdk) =>
  startHost({ dataFolder, port: 0, access, modules: [withoutTrust(claudeCodeAdapter({ sdk }))] });

export const connect = (host: RunningHost) =>
  TestClock.withLive(connectToHost({ url: host.url, access }));

export const wholeOf = (client: HostClient, sessionId: SessionId) =>
  client.OpenSession({ sessionId }).pipe(
    Stream.runHead,
    Effect.map(Option.getOrThrow),
    Effect.map((update) => (update._tag === "WholeSession" ? update : assert.fail(update._tag))),
  );

export const settingsOf = (client: HostClient, sessionId: SessionId) =>
  client.OpenSessionSettings({ sessionId }).pipe(Stream.runHead, Effect.map(Option.getOrThrow));

export const startSession = (client: HostClient, played: string) =>
  Effect.gen(function* () {
    const project = yield* client.ProjectForFolder({ folder });
    const { id } = yield* client.StartSession({ projectId: project.id });
    const { permissionMode, plan } = recordedSettings(played);
    yield* client.ChangeSessionSettings({ sessionId: id, permissionMode, plan });
    return id;
  });

/** Waits until the Harness declared what it can be set to in the Session's folder. */
export const untilDeclared = Effect.fnUntraced(function* (
  client: HostClient,
  sessionId: SessionId,
) {
  for (let step = 0; step <= 600; step += 1) {
    if ((yield* settingsOf(client, sessionId)).declared.options.length > 0) {
      return;
    }
    yield* TestClock.adjust("100 millis");
  }
  return assert.fail("The Harness declared no Harness Options.");
});

export const send = (client: HostClient, sessionId: SessionId, text: string) =>
  Effect.gen(function* () {
    const itemId = SessionItemId.make(randomUUID());
    yield* client.SendMessage({ sessionId, itemId, text });
    return itemId;
  });

/** At most a minute of the clock, in steps of 100 milliseconds. */
export const playUntil = Effect.fnUntraced(function* (
  client: HostClient,
  sessionId: SessionId,
  until: (whole: WholeSession) => boolean,
) {
  for (let step = 0; step <= 600; step += 1) {
    const whole = yield* wholeOf(client, sessionId);
    if (until(whole)) {
      return whole;
    }
    yield* TestClock.adjust("100 millis");
  }
  return assert.fail("The Session did not come to the state awaited.");
});

export const turnsEnded = (count: number) => (whole: WholeSession) =>
  whole.turns.length === count && whole.turns.every((turn) => turn.end !== null);

export const answersOf = (whole: WholeSession) =>
  whole.items.flatMap((item) => (item.content._tag === "AnswerText" ? [item.content.text] : []));

export const taskOpen = (whole: WholeSession) =>
  whole.items.some((item) => item.content._tag === "BackgroundTask" && item.closing === null);

interface Started {
  readonly resume: string | null;
  readonly permissionMode: unknown;
  readonly bypass: unknown;
  readonly model: unknown;
  readonly effort: unknown;
}

/**
 * The recording played as `playback` says, with `picked-model`'s start-up answer, noting each query's
 * start, message handed in and setting set on a running query, in one order in `happened`. A setting
 * takes effect once `beforeSetting` is done, and fails where that fails, as Claude Code's refusal.
 */
export const noting = (
  recording: string,
  playback: PlaybackOptions = {},
  beforeSetting: (setting: string) => Effect.Effect<void, AgentSdkFailed> = () => Effect.void,
) => {
  const played = replayRecording(recording, playback);
  const started: Array<Started> = [];
  const modesSet: Array<string> = [];
  const settingsSet: Array<string> = [];
  const handedIn: Array<unknown> = [];
  const happened: Array<string> = [];
  async function* notedAsHandedIn(prompt: AsyncIterable<SDKUserMessage>) {
    for await (const message of prompt) {
      handedIn.push(message.message.content);
      happened.push(`handed in ${JSON.stringify(message.message.content)}`);
      yield message;
    }
  }
  const set = (setting: string, call: Effect.Effect<void, AgentSdkFailed>) =>
    Effect.andThen(
      Effect.sync(() => {
        settingsSet.push(setting);
        happened.push(setting);
      }),
      Effect.andThen(beforeSetting(setting), call),
    );
  const sdk: AgentSdk = {
    ...played,
    startUp: replayRecording(declaringModels).startUp,
    query: (params) =>
      Effect.andThen(
        Effect.sync(() =>
          started.push({
            resume: params.options.resume ?? null,
            permissionMode: params.options.permissionMode,
            bypass: params.options.allowDangerouslySkipPermissions,
            model: params.options.model,
            effort: params.options.effort,
          }),
        ),
        Effect.map(
          played.query({ ...params, prompt: notedAsHandedIn(params.prompt) }),
          (running) => ({
            ...running,
            setPermissionMode: (mode: SettableMode) =>
              Effect.andThen(
                Effect.sync(() => modesSet.push(mode)),
                set(`setPermissionMode ${mode}`, running.setPermissionMode(mode)),
              ),
            setModel: (model: string) => set(`setModel ${model}`, running.setModel(model)),
            applyFlagSettings: (settings: { readonly effortLevel: EffortLevel }) =>
              set(`applyFlagSettings ${settings.effortLevel}`, running.applyFlagSettings(settings)),
          }),
        ),
      ),
  };
  return {
    sdk,
    started,
    modesSet,
    settingsSet,
    handedIn,
    happened,
    queries: played.queries,
    replaceProgram: played.replaceProgram,
  };
};
