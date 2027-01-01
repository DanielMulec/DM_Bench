import type { CanUseTool } from "@anthropic-ai/claude-agent-sdk";
import { Clock, Effect, Option, Stream } from "effect";

import type { AgentQuery, AgentSdk, OnceParams, QueryParams, StartUpAnswer } from "../agent-sdk.ts";
import type { SettableMode } from "../modes.ts";
import { askFieldsOf } from "./format.ts";
import type { Ask, Call, Entry } from "./format.ts";
import { startOf, titleCallOf } from "./recorded.ts";

/**
 * An Agent SDK that passes everything through to another and writes it down as entries of
 * a recording, each at its time on Effect's clock. Claude Code's start-up answer is passed on from
 * the first message it came before, so that a playback knows it at the same messages.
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
    const query = { ...startOf(params.options), ...(title === undefined ? null : { title }) };
    const queryPlace = entries.push({ query }) - 1;
    let startUp = Option.none<StartUpAnswer>();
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
              const ask: Ask = { tool, input, toolUseID, ...askFieldsOf(asked) };
              const place = entries.push({ t, ask, answer: null }) - 1;
              const answer = await canUseTool(tool, input, asked);
              entries[place] = { t, ask, answer };
              entries.push({ t: since(), answered: toolUseID });
              return answer;
            }) satisfies CanUseTool,
          };
    const running = yield* sdk.query({ ...params, prompt: prompt(), options });
    const signInVariables = [...running.signInVariables];
    if (signInVariables.length > 0) {
      entries[queryPlace] = { query: { ...query, signInVariables } };
    }
    const recorded = <E>(call: Call, made: Effect.Effect<void, E>) =>
      Effect.andThen(
        Effect.sync(() => {
          entries.push({ t: since(), call });
        }),
        made,
      );
    return {
      startUpAnswer: Effect.sync(() => startUp),
      signInVariables: running.signInVariables,
      messages: running.messages.pipe(
        Stream.tap((message) =>
          Effect.map(running.startUpAnswer, (answer) => {
            if (Option.isNone(startUp) && Option.isSome(answer)) {
              startUp = answer;
              entries.push({ t: since(), startUp: answer.value });
            }
            entries.push({ t: since(), out: message });
          }),
        ),
      ),
      interrupt: recorded("interrupt", running.interrupt),
      setPermissionMode: (mode: SettableMode) =>
        recorded({ setPermissionMode: mode }, running.setPermissionMode(mode)),
      setModel: (model: string) => recorded({ setModel: model }, running.setModel(model)),
      applyFlagSettings: ({ effortLevel }) =>
        recorded(
          { applyFlagSettings: { effortLevel } },
          running.applyFlagSettings({ effortLevel }),
        ),
      programReplaced: running.programReplaced,
      stopTask: (taskId: string) => recorded({ stopTask: taskId }, running.stopTask(taskId)),
      renameSession: (title: string, conversationId: string) =>
        Effect.tap(running.renameSession(title, conversationId), () =>
          Effect.sync(() => {
            entries.push({ t: since(), renamed: { conversation: conversationId, name: title } });
          }),
        ),
    } satisfies AgentQuery;
  }),
});
