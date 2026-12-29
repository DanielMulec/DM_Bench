import type { CanUseTool } from "@anthropic-ai/claude-agent-sdk";
import { Clock, Effect, Option, Stream } from "effect";

import type { AgentQuery, AgentSdk, OnceParams, QueryParams } from "../agent-sdk.ts";
import type { SettableMode } from "../modes.ts";
import { shownOf } from "./format.ts";
import type { Ask, Entry } from "./format.ts";
import { startOf, titleCallOf } from "./recorded.ts";

/**
 * An Agent SDK that passes everything through to another and writes it down as entries of
 * a recording, each at its time on Effect's clock.
 */
export const recordingThrough = (sdk: AgentSdk, entries: Array<Entry>): AgentSdk => ({
  renameSession: (params) =>
    Effect.tap(sdk.renameSession(params), () =>
      Effect.sync(() => {
        entries.push({ named: { conversation: params.sessionId, name: params.title } });
      }),
    ),
  readTitle: (params) => sdk.readTitle(params),
  queryOnce: Effect.fnUntraced(function* (params: OnceParams) {
    const clock = yield* Clock.Clock;
    const started = clock.currentTimeMillisUnsafe();
    entries.push({ titleCall: titleCallOf(params) });
    const messages = yield* sdk.queryOnce(params);
    return messages.pipe(
      Stream.tap((message) =>
        Effect.sync(() => {
          entries.push({ t: clock.currentTimeMillisUnsafe() - started, titleOut: message });
        }),
      ),
    );
  }),
  startUp: (workingFolder) =>
    Effect.gen(function* () {
      const clock = yield* Clock.Clock;
      const started = clock.currentTimeMillisUnsafe();
      const answer = yield* sdk.startUp(workingFolder);
      entries.push({ t: clock.currentTimeMillisUnsafe() - started, startUp: answer });
      return answer;
    }),
  query: Effect.fnUntraced(function* (params: QueryParams) {
    const clock = yield* Clock.Clock;
    const started = clock.currentTimeMillisUnsafe();
    const since = () => clock.currentTimeMillisUnsafe() - started;
    const { title } = params.options;
    entries.push({
      query: { ...startOf(params.options), ...(title === undefined ? null : { title }) },
    });
    let startUpWritten = false;
    async function* prompt() {
      for await (const message of params.prompt) {
        entries.push({ t: since(), in: message });
        yield message;
      }
    }
    const canUseTool = params.options.canUseTool;
    const options =
      canUseTool === undefined
        ? params.options
        : {
            ...params.options,
            canUseTool: (async (tool, input, asked) => {
              const t = since();
              const { toolUseID } = asked;
              const ask: Ask = { tool, input, toolUseID, ...shownOf(asked) };
              const place = entries.push({ t, ask, answer: null }) - 1;
              const answer = await canUseTool(tool, input, asked);
              entries[place] = { t, ask, answer };
              entries.push({ t: since(), answered: toolUseID });
              return answer;
            }) satisfies CanUseTool,
          };
    const running = yield* sdk.query({ ...params, prompt: prompt(), options });
    return {
      startUpAnswer: Effect.tap(running.startUpAnswer, (answer) =>
        Effect.sync(() => {
          if (Option.isSome(answer) && !startUpWritten) {
            startUpWritten = true;
            entries.push({ t: since(), startUp: answer.value });
          }
        }),
      ),
      messages: running.messages.pipe(
        Stream.tap((message) =>
          Effect.sync(() => {
            entries.push({ t: since(), out: message });
          }),
        ),
      ),
      interrupt: Effect.andThen(
        Effect.sync(() => {
          entries.push({ t: since(), call: "interrupt" });
        }),
        running.interrupt,
      ),
      setPermissionMode: (mode: SettableMode) =>
        Effect.andThen(
          Effect.sync(() => {
            entries.push({ t: since(), call: { setPermissionMode: mode } });
          }),
          running.setPermissionMode(mode),
        ),
      setModel: (model: string) =>
        Effect.andThen(
          Effect.sync(() => {
            entries.push({ t: since(), call: { setModel: model } });
          }),
          running.setModel(model),
        ),
      applyFlagSettings: ({ effortLevel }) =>
        Effect.andThen(
          Effect.sync(() => {
            entries.push({ t: since(), call: { applyFlagSettings: { effortLevel } } });
          }),
          running.applyFlagSettings({ effortLevel }),
        ),
      programReplaced: running.programReplaced,
      stopTask: (taskId: string) =>
        Effect.andThen(
          Effect.sync(() => {
            entries.push({ t: since(), call: { stopTask: taskId } });
          }),
          running.stopTask(taskId),
        ),
      renameSession: (title: string, conversationId: string) =>
        Effect.tap(running.renameSession(title, conversationId), () =>
          Effect.sync(() => {
            entries.push({ t: since(), renamed: { conversation: conversationId, name: title } });
          }),
        ),
    } satisfies AgentQuery;
  }),
});
