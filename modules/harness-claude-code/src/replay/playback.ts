import type { PermissionResult, SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { Deferred, Duration, Effect, Option, Queue, Stream } from "effect";

import { AgentSdkFailed } from "../agent-sdk.ts";
import type { AgentQuery, AgentSdk, OnceParams, QueryParams, StartUpAnswer } from "../agent-sdk.ts";
import type { SettableMode } from "../modes.ts";
import { isMessage, readRecording } from "./format.ts";
import type { Ask, Call, QueryStart } from "./format.ts";
import { playedTitleCall, recordedOf, startOf, titleCallFor, titleCallOf } from "./recorded.ts";
import type { Played } from "./recorded.ts";

const withReplaced = (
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

const answerText = (answer: PermissionResult | null): string | undefined =>
  answer?.behavior === "deny" ? answer.message : undefined;

const allowedAnswersJson = (answer: PermissionResult | null): string =>
  JSON.stringify((answer?.behavior === "allow" ? answer.updatedInput?.["answers"] : null) ?? null);

const whyUnlikeRecorded = (
  tool: string,
  recorded: PermissionResult | null,
  given: PermissionResult | null,
): string | undefined => {
  if (given?.behavior !== recorded?.behavior) {
    return `The recording was answered ${recorded?.behavior ?? "nothing"} on ${tool} and is answered ${given?.behavior ?? "nothing"}.`;
  }
  const [then, now] = [allowedAnswersJson(recorded), allowedAnswersJson(given)];
  return then === now
    ? undefined
    : `The recording was given the answers ${then} on ${tool} and is given ${now}.`;
};

const callText = (call: Call): string => JSON.stringify(call);

const startMatchedOn = ({ title: _title, ...start }: QueryStart): string => JSON.stringify(start);

const conversationOf = (entries: ReadonlyArray<Played>): string | null =>
  entries.flatMap((entry) =>
    "out" in entry && entry.out.type === "system" && entry.out.subtype === "init"
      ? [entry.out.session_id]
      : [],
  )[0] ?? null;

/**
 * A name the Harness Adapter gave one of Claude Code's conversations, as a playback notes it:
 * Claude Code's id of the conversation, as the recording names it, or null when the recorded
 * query names none; the name; and whether a new conversation was started with it or it was
 * written into one later.
 */
interface NameNoted {
  readonly conversation: string | null;
  readonly name: string;
  readonly how: "startedWith" | "written";
}

/** An Agent SDK that plays a recording, and the names it noted, in their order. */
export interface Playback extends AgentSdk {
  /** The names noted so far. */
  readonly names: ReadonlyArray<NameNoted>;
  /** The names noted, once at least `count` of them are. */
  readonly namesUpTo: (count: number) => Effect.Effect<ReadonlyArray<NameNoted>>;
}

/**
 * An Agent SDK that plays the recording with that name: a query plays the recorded query
 * that resumed the same conversation at the same place, with Claude Code started in the same
 * mode, and fails when the recording has no such query. It reads each message handed in
 * where the recording took one and fails when that message is not the recorded one, asks the Harness Adapter about a tool where Claude
 * Code asked, waits for its answer where the recording took it and fails when the answer is
 * not the recorded one, waits for the Harness Adapter's call where the recording holds one,
 * and delivers the recorded messages at their times. A recorded answer to a question is the
 * same only with the same answers, and a recorded call only with the same call. As Claude Code
 * does, an interrupt and the query's end give up every ask still waiting for its answer. An
 * interrupt where the recording holds none still to come ends what it delivers at once, as a
 * Claude Code that stops and gives no result, as when DM Bench's stop interrupts a Turn that
 * was recorded without a stop; beside that, a call the recording does not hold changes nothing
 * in what it delivers, but fails the next call it holds.
 * A query gives its start-up answer where the recording holds one, and none when it holds
 * none. Asked for a start-up answer without a message, it gives the one the recording holds,
 * at its time, and fails when it holds none. A title call plays a recorded title call that
 * asked the same, each message at its time, and fails when the recording holds none, as a
 * Claude Code that gives no title.
 * It notes, in `names`, the title a query that starts a new conversation gives it, which a
 * query that resumes one does not take, as Claude Code keeps the resumed one's own; and each
 * name written into a conversation the recording holds, in a folder a query of this playback
 * ran it in, or in any folder when none did, as after a restart. Writing one into any other
 * fails in Claude Code's words, as for a conversation it does not keep. A test reads the names
 * from here and never from Claude Code's files.
 */
export const replayRecording = (name: string): Playback => {
  const { asked, queries, titleCalls } = recordedOf(readRecording(name));
  const titleCallsMadeByAsked = new Map<string, number>();
  const names: Array<NameNoted> = [];
  const waitingForNames = new Set<() => void>();
  const note = (noted: NameNoted) => {
    names.push(noted);
    for (const wake of waitingForNames) {
      wake();
    }
  };
  const namesUpTo = (count: number) =>
    Effect.callback<ReadonlyArray<NameNoted>>((resume) => {
      const wake = () => {
        if (names.length >= count) {
          waitingForNames.delete(wake);
          resume(Effect.succeed([...names]));
        }
      };
      waitingForNames.add(wake);
      wake();
      return Effect.sync(() => waitingForNames.delete(wake));
    });
  const conversationsHeld = new Set(
    queries.flatMap(({ entries }) => conversationOf(entries) ?? []),
  );
  const foldersRunIn = new Map<string, Set<string | undefined>>();
  return {
    names,
    namesUpTo,
    renameSession: ({ dir, sessionId, title }) =>
      Effect.suspend(() => {
        const folders = foldersRunIn.get(sessionId);
        if (!conversationsHeld.has(sessionId) || (folders !== undefined && !folders.has(dir))) {
          return Effect.fail(
            new AgentSdkFailed({
              message: `Session ${sessionId} not found in project directory for ${dir}`,
            }),
          );
        }
        note({ conversation: sessionId, name: title, how: "written" });
        return Effect.void;
      }),
    queryOnce: (params: OnceParams) =>
      Effect.suspend(() => {
        const titleCall = titleCallOf(params);
        const key = JSON.stringify(titleCall);
        const place = titleCallsMadeByAsked.get(key) ?? 0;
        titleCallsMadeByAsked.set(key, place + 1);
        return Effect.map(titleCallFor(name, titleCalls, titleCall, place), playedTitleCall);
      }),
    startUp:
      asked === undefined
        ? Effect.fail(
            new AgentSdkFailed({ message: `The recording ${name} holds no start-up answer.` }),
          )
        : Effect.as(Effect.sleep(Duration.millis(asked.t)), asked.startUp),
    query: Effect.fnUntraced(function* ({ options, prompt }: QueryParams) {
      const start = startOf(options);
      const entries = queries.find(
        (recorded) => startMatchedOn(recorded.start) === startMatchedOn(start),
      )?.entries;
      if (entries === undefined) {
        return yield* new AgentSdkFailed({
          message: `The recording ${name} has no query that resumes ${JSON.stringify(start)}.`,
        });
      }
      const conversation = conversationOf(entries);
      if (conversation !== null) {
        foldersRunIn.set(
          conversation,
          (foldersRunIn.get(conversation) ?? new Set()).add(options.cwd),
        );
      }
      if (options.resume === undefined && options.title !== undefined) {
        note({ conversation, name: options.title, how: "startedWith" });
      }
      const calls = yield* Queue.unbounded<Call>();
      const callsMade: Array<Call> = [];
      let callsTaken = 0;
      let playingAt = 0;
      const stoppedWithoutInterruptAhead = yield* Deferred.make<void>();
      const interruptAhead = () =>
        entries.slice(playingAt).some((entry) => "call" in entry && entry.call === "interrupt");
      const call = (madeNow: Call) =>
        Effect.andThen(
          Effect.sync(() => callsMade.push(madeNow)),
          Queue.offer(calls, madeNow),
        ).pipe(Effect.asVoid);
      let startedUp = Option.none<StartUpAnswer>();
      const handedIn = prompt[Symbol.asyncIterator]();
      const nowByRecorded = new Map<string, string>();
      const replace = (recorded: string | undefined, now: string | undefined) => {
        if (recorded !== undefined && now !== undefined && recorded !== now) {
          nowByRecorded.set(recorded, now);
        }
      };
      let played = 0;
      const timeWhatFollowsFrom = (t: number) => {
        played = Math.max(played, t);
      };
      const takeHandedIn = (recorded: SDKUserMessage) =>
        Effect.flatMap(
          Effect.promise(() => handedIn.next()),
          (next): Effect.Effect<void, AgentSdkFailed> => {
            const message = next.done === true ? undefined : next.value;
            if (
              JSON.stringify(message?.message.content) !== JSON.stringify(recorded.message.content)
            ) {
              return Effect.fail(
                new AgentSdkFailed({
                  message: `The recording took ${JSON.stringify(recorded.message.content)} and was handed ${JSON.stringify(message?.message.content)}.`,
                }),
              );
            }
            return Effect.sync(() => replace(recorded.uuid, message?.uuid));
          },
        );
      const answeredLater = new Set(
        entries.flatMap((entry) => ("answered" in entry ? [entry.answered] : [])),
      );
      const asksWaitingByToolUse = new Map<
        string,
        {
          readonly recorded: { readonly ask: Ask; readonly answer: PermissionResult | null };
          readonly answer: Promise<PermissionResult | null>;
          readonly abort: AbortController;
        }
      >();
      const giveUpAsks = Effect.sync(() => {
        for (const waiting of asksWaitingByToolUse.values()) {
          waiting.abort.abort();
        }
      });
      yield* Effect.addFinalizer(() => giveUpAsks);
      const ask = (recorded: { readonly ask: Ask; readonly answer: PermissionResult | null }) =>
        Effect.suspend(() => {
          const { canUseTool } = options;
          if (canUseTool === undefined) {
            return Effect.fail(
              new AgentSdkFailed({
                message: `The recording asked about ${recorded.ask.tool} and the Harness Adapter gave no way to answer.`,
              }),
            );
          }
          const { input, tool, toolUseID, ...shown } = recorded.ask;
          const abort = new AbortController();
          const answer = canUseTool(tool, input, {
            ...shown,
            signal: abort.signal,
            toolUseID,
            requestId: toolUseID,
          });
          asksWaitingByToolUse.set(toolUseID, { recorded, answer, abort });
          const neverAnswered = recorded.answer === null;
          return answeredLater.has(toolUseID) || neverAnswered ? Effect.void : answered(toolUseID);
        });
      const answered = (toolUseId: string) =>
        Effect.suspend(() => {
          const waiting = asksWaitingByToolUse.get(toolUseId);
          if (waiting === undefined) {
            return Effect.fail(
              new AgentSdkFailed({
                message: `The recording took an answer about ${toolUseId} before Claude Code asked.`,
              }),
            );
          }
          const { recorded } = waiting;
          return Effect.flatMap(
            Effect.promise(() => waiting.answer),
            (answer): Effect.Effect<void, AgentSdkFailed> => {
              asksWaitingByToolUse.delete(toolUseId);
              const unlike = whyUnlikeRecorded(recorded.ask.tool, recorded.answer, answer);
              return unlike === undefined
                ? Effect.sync(() => replace(answerText(recorded.answer), answerText(answer)))
                : Effect.fail(new AgentSdkFailed({ message: unlike }));
            },
          );
        });
      const takeCall = (recorded: Call, place: number) => {
        const taken = Effect.flatMap(Queue.take(calls), (call) =>
          callText(call) === callText(recorded)
            ? Effect.void
            : Effect.fail(
                new AgentSdkFailed({
                  message: `The recording took the call ${callText(recorded)} and was made ${callText(call)}.`,
                }),
              ),
        );
        const answeredWithout = Effect.promise(() =>
          Promise.race([...asksWaitingByToolUse.values()].map((waiting) => waiting.answer)),
        ).pipe(
          Effect.andThen(
            Effect.suspend(() =>
              callsMade.length > place
                ? Effect.never
                : Effect.fail(
                    new AgentSdkFailed({
                      message: `The recording took the call ${callText(recorded)} before the answer, and the answer came without it.`,
                    }),
                  ),
            ),
          ),
        );
        return recorded === "interrupt" ? taken : Effect.raceFirst(taken, answeredWithout);
      };
      const play = (entry: Played): Stream.Stream<SDKMessage, AgentSdkFailed> => {
        if ("in" in entry) {
          return Stream.fromEffectDrain(takeHandedIn(entry.in));
        }
        if ("call" in entry) {
          timeWhatFollowsFrom(entry.t);
          const place = callsTaken;
          callsTaken += 1;
          return Stream.fromEffectDrain(takeCall(entry.call, place));
        }
        if ("answered" in entry) {
          timeWhatFollowsFrom(entry.t);
          return Stream.fromEffectDrain(answered(entry.answered));
        }
        const wait = Duration.millis(Math.max(0, entry.t - played));
        played = Math.max(played, entry.t);
        if ("startUp" in entry) {
          return Stream.fromEffectDrain(
            Effect.andThen(
              Effect.sleep(wait),
              Effect.sync(() => {
                startedUp = Option.some(entry.startUp);
              }),
            ),
          );
        }
        if ("ask" in entry) {
          return Stream.fromEffectDrain(Effect.andThen(Effect.sleep(wait), ask(entry)));
        }
        return Stream.fromEffect(
          Effect.as(Effect.sleep(wait), withReplaced(entry.out, nowByRecorded)),
        );
      };
      return {
        startUpAnswer: Effect.sync(() => startedUp),
        messages: Stream.fromIterable([...entries.entries()]).pipe(
          Stream.flatMap(([place, entry]) => {
            playingAt = place;
            return play(entry);
          }),
          Stream.interruptWhen(Deferred.await(stoppedWithoutInterruptAhead)),
        ),
        interrupt: Effect.andThen(
          giveUpAsks,
          Effect.suspend(() =>
            interruptAhead()
              ? call("interrupt")
              : Deferred.succeed(stoppedWithoutInterruptAhead, undefined),
          ),
        ).pipe(Effect.asVoid),
        setPermissionMode: (mode: SettableMode) => call({ setPermissionMode: mode }),
      } satisfies AgentQuery;
    }),
  };
};
