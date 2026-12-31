import type { SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { connectToHost } from "@dm-bench/core/client";
import type { HostClient } from "@dm-bench/core/client";
import { startHost } from "@dm-bench/core/host";
import type { HostModule, RunningHost } from "@dm-bench/core/host";
import type { SessionId, WholeSession } from "@dm-bench/core/shapes";
import { wholeOf } from "@dm-bench/core/test-requests";
import { assert } from "@effect/vitest";
import { Deferred, Effect, Exit, Fiber, Option, Queue, Redacted, Scope, Stream } from "effect";
import { TestClock } from "effect/testing";
import { randomUUID } from "node:crypto";

import type { AgentQuery, AgentQueryClosed, AgentSdkFailed } from "../agent-sdk.ts";
import { claudeCodeAdapter } from "../host.ts";
import type { AgentSdk, ClaudeCodeOptions } from "../host.ts";
import type { ReportedMode } from "../modes.ts";
import { readRecording, recordedSettings, replayRecording } from "../recordings.ts";
import type { SettingCall } from "../recordings.ts";
import type { Playback, PlaybackOptions } from "../replay/playback.ts";
import { recordedOf } from "../replay/recorded.ts";
import { withoutTrust } from "./adapters.ts";
import { throwawayFolder } from "./throwaway-folders.ts";

export { send, wholeOf } from "@dm-bench/core/test-requests";

const access = Redacted.make("the-windows-access-for-this-test");
const folder = "/Users/someone/code/app";
const declaringModels = "picked-model";

export const throwawayDataFolder = throwawayFolder("dm-bench-claude-code-test-");

/**
 * A Host on `sdk`, and on Claude Code's folders and reads of its files as `claudeCode` names them, with
 * the Harness Adapter as `change` makes it.
 */
export const hostOn = (
  dataFolder: string,
  sdk: AgentSdk,
  claudeCode: Omit<ClaudeCodeOptions, "sdk"> = {},
  change: (module: HostModule) => HostModule = (module) => module,
) =>
  startHost({
    dataFolder,
    port: 0,
    access,
    modules: [change(withoutTrust(claudeCodeAdapter({ ...claudeCode, sdk })))],
  });

/**
 * A Client of the Host. The connection's pings and its time limits run on real time, as they do in the
 * Window, so that moving the test clock on does not time the connection out.
 */
export const connect = (host: RunningHost) =>
  TestClock.withLive(connectToHost({ url: host.url, access }));

/**
 * Stops the Host, moving the clock on while it stops, as a recorded answer to the stop passes on it. Of
 * a recording without one the Host is stopped with the clock standing, so that its Turn goes no further.
 */
export const stopHostMovingClock = Effect.fnUntraced(function* (run: Scope.Closeable) {
  const stopping = yield* Effect.forkChild(Scope.close(run, Exit.void));
  while (stopping.pollUnsafe() === undefined) {
    yield* TestClock.adjust("100 millis");
  }
  yield* Fiber.join(stopping);
});

/** The Agent SDK `sdk`, which does `interrupted` once the Harness Adapter interrupts a query. */
export const signallingInterrupt = (
  sdk: AgentSdk,
  interrupted: Deferred.Deferred<void>,
): AgentSdk => ({
  ...sdk,
  query: (params) =>
    Effect.map(sdk.query(params), (running) => ({
      ...running,
      interrupt: Effect.andThen(Deferred.succeed(interrupted, undefined), running.interrupt),
    })),
});

/** Waits, without moving the clock, until the Session holds what `until` says. */
export const untilStill = Effect.fnUntraced(function* (
  client: HostClient,
  sessionId: SessionId,
  until: (whole: WholeSession) => boolean,
) {
  for (let asked = 0; asked < 1000; asked += 1) {
    const whole = yield* wholeOf(client, sessionId);
    if (until(whole)) {
      return whole;
    }
  }
  return assert.fail("The Session did not come to the state awaited while the clock stood still.");
});

export const settingsOf = (client: HostClient, sessionId: SessionId) =>
  client.OpenSessionSettings({ sessionId }).pipe(Stream.runHead, Effect.map(Option.getOrThrow));

/** A new Session in `inFolder`, set to what the recording was made with. */
export const startSession = (client: HostClient, played: string, inFolder = folder) =>
  Effect.gen(function* () {
    const project = yield* client.ProjectForFolder({ folder: inFolder });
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

/** The playback's queries once `ended` of them have ended, or as they stand after 1000 looks. */
export const queriesOnceEnded = Effect.fnUntraced(function* (
  client: HostClient,
  playback: Playback,
  ended: number,
) {
  for (let asked = 0; asked < 1000 && playback.queries().ended < ended; asked += 1) {
    yield* client.DescribeHost();
  }
  return playback.queries();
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

export const turnsEnded = (count: number) => (whole: Pick<WholeSession, "turns">) =>
  whole.turns.length === count && whole.turns.every((turn) => turn.end !== null);

export const answersOf = (whole: WholeSession) =>
  whole.items.flatMap((item) => (item.content._tag === "AnswerText" ? [item.content.text] : []));

export const taskOpen = (whole: WholeSession) =>
  whole.items.some((item) => item.content._tag === "BackgroundTask" && item.closing === null);

/** How each Background Task of the Session closed, in its order; null for one still open. */
export const taskClosings = (whole: WholeSession) =>
  whole.items.flatMap((item) => (item.content._tag === "BackgroundTask" ? [item.closing] : []));

interface Started {
  readonly resume: string | null;
  readonly resumeAt: string | null;
  readonly permissionMode: unknown;
  readonly bypass: unknown;
  readonly model: unknown;
  readonly effort: unknown;
}

/** What a test sees of a query: a message handed in, or a call that sets what it goes on with. */
type Happened = { readonly handedIn: unknown } | SettingCall;

/** How the settings set on a running query, and the reads of Claude Code's program, are played. */
export interface NotingOptions {
  /** Done before each setting takes effect; where it fails, the setting fails as Claude Code's refusal. */
  readonly beforeSetting?: (
    setting: SettingCall,
  ) => Effect.Effect<void, AgentSdkFailed | AgentQueryClosed>;
  /** Done before each read of whether Claude Code's program on disk was replaced. */
  readonly beforeProgramRead?: Effect.Effect<void>;
  /** Whether Claude Code is deaf to an interrupt, which then neither ends its Turn nor its query. */
  readonly deafToInterrupt?: boolean;
  /** What Claude Code delivers on an interrupt, in place of the recording's; its query goes on. */
  readonly answersInterruptWith?: SDKMessage;
}

/**
 * A message of Claude Code's that its commands changed to one named `name`. The Host shows it only
 * once the Harness Adapter read every message Claude Code delivered before it, so a test waits for it.
 */
export const commandsNamed = (name: string): SDKMessage => ({
  type: "system",
  subtype: "commands_changed",
  commands: [{ name, description: "A command of the test's own", argumentHint: "" }],
  uuid: randomUUID(),
  session_id: "",
});

/** The first result a recording's first query delivered. */
export const firstResultOf = (recording: string): SDKMessage => {
  const line = recordedOf(readRecording(recording)).queries[0]?.entries.find(
    (entry) => "out" in entry && entry.out.type === "result",
  );
  return line !== undefined && "out" in line ? line.out : assert.fail("No result was recorded.");
};

/** A message of Claude Code's that it is in `mode` now. */
export const modeReport = (mode: ReportedMode): SDKMessage => ({
  type: "system",
  subtype: "status",
  status: null,
  permissionMode: mode,
  uuid: randomUUID(),
  session_id: "",
});

/** Waits, without moving the clock, until the Session's Slash Commands hold one named `name`. */
export const untilCommandListed = Effect.fnUntraced(function* (
  client: HostClient,
  sessionId: SessionId,
  name: string,
) {
  for (let asked = 0; asked < 1000; asked += 1) {
    const { declared } = yield* settingsOf(client, sessionId);
    if (declared.slashCommands.some((command) => command.name === name)) {
      return;
    }
  }
  return assert.fail(`The Session's Slash Commands never held ${name}.`);
});

/**
 * The recording played as `playback` says, with `picked-model`'s start-up answer, noting each query's
 * start, message handed in and setting set on a running query, in one order in `happened`; `announce`
 * delivers a message of Claude Code's on the query started last, beside the recording's.
 */
export const noting = (
  recording: string,
  playback: PlaybackOptions = {},
  {
    beforeProgramRead = Effect.void,
    beforeSetting = () => Effect.void,
    deafToInterrupt = false,
    answersInterruptWith,
  }: NotingOptions = {},
) => {
  const played = replayRecording(recording, playback);
  const started: Array<Started> = [];
  const settingsSet: Array<SettingCall> = [];
  const handedIn: Array<unknown> = [];
  const happened: Array<Happened> = [];
  const announced = Effect.runSync(Queue.unbounded<SDKMessage>());
  let endsNow = Deferred.makeUnsafe<void>();
  async function* notedAsHandedIn(prompt: AsyncIterable<SDKUserMessage>) {
    for await (const message of prompt) {
      handedIn.push(message.message.content);
      happened.push({ handedIn: message.message.content });
      yield message;
    }
  }
  const set = (
    setting: SettingCall,
    call: Effect.Effect<void, AgentSdkFailed | AgentQueryClosed>,
  ) =>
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
            resumeAt: params.options.resumeSessionAt ?? null,
            permissionMode: params.options.permissionMode,
            bypass: params.options.allowDangerouslySkipPermissions,
            model: params.options.model,
            effort: params.options.effort,
          }),
        ),
        Effect.map(
          played.query({ ...params, prompt: notedAsHandedIn(params.prompt) }),
          (running): AgentQuery => {
            const ends = Deferred.makeUnsafe<void>();
            endsNow = ends;
            return {
              ...running,
              messages: running.messages.pipe(
                Stream.merge(Stream.fromQueue(announced), { haltStrategy: "left" }),
                Stream.interruptWhen(Deferred.await(ends)),
              ),
              setPermissionMode: (mode) =>
                set({ setPermissionMode: mode }, running.setPermissionMode(mode)),
              setModel: (model) => set({ setModel: model }, running.setModel(model)),
              applyFlagSettings: ({ effortLevel }) =>
                set(
                  { applyFlagSettings: { effortLevel } },
                  running.applyFlagSettings({ effortLevel }),
                ),
              programReplaced: Effect.andThen(beforeProgramRead, running.programReplaced),
              interrupt:
                answersInterruptWith !== undefined
                  ? Queue.offer(announced, answersInterruptWith).pipe(Effect.asVoid)
                  : deafToInterrupt
                    ? Effect.void
                    : running.interrupt,
            };
          },
        ),
      ),
  };
  return {
    sdk,
    started,
    settingsSet,
    handedIn,
    happened,
    queries: played.queries,
    replaceProgram: played.replaceProgram,
    announce: (message: SDKMessage) => Queue.offer(announced, message),
    endQuery: () => Deferred.succeed(endsNow, undefined),
  };
};
