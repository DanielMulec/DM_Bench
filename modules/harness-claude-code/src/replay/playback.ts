import type { PermissionResult, SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { Deferred, Duration, Effect, Option, Queue, Stream } from "effect";

import { AgentSdkFailed } from "../agent-sdk.ts";
import type { AgentQuery, AgentSdk, OnceParams, QueryParams, StartUpAnswer } from "../agent-sdk.ts";
import type { SettableMode } from "../modes.ts";
import { readRecording } from "./format.ts";
import { namesNoted } from "./names-noted.ts";
import type { NameNoted } from "./names-noted.ts";
import type { Ask, Call, QueryStart, SettingCall } from "./format.ts";
import {
  callsOf,
  conversationOf,
  asAskedNow,
  queryResumingAfter,
  playedTitleCall,
  recordedOf,
  recordedTime,
  renameTaken,
  startedNow,
  startOf,
  titleCallFor,
  titleCallOf,
  titlesAnnounced,
} from "./recorded.ts";
import type { Played } from "./recorded.ts";
import { answerText, callText, whyUnlikeRecorded, withReplaced } from "./unlike.ts";

const startMatchedOn = ({ title: _title, ...start }: QueryStart): string => JSON.stringify(start);

/** An Agent SDK that plays a recording, and the names it noted, in their order. */
export interface Playback extends AgentSdk {
  /** The names noted so far. */
  readonly names: ReadonlyArray<NameNoted>;
  /** The names noted, once at least `count` of them are. */
  readonly namesUpTo: (count: number) => Effect.Effect<ReadonlyArray<NameNoted>>;
  /** How many queries the Harness Adapter started, and how many of them it ended. */
  readonly queries: () => { readonly started: number; readonly ended: number };
  /**
   * Replaces Claude Code's program on disk, as an update of Claude Code does: each query started
   * before reports it replaced from then on.
   */
  readonly replaceProgram: () => void;
}

/** How a test plays a recording otherwise than as it was made. */
export interface PlaybackOptions {
  /**
   * The lines each query plays, from the lines the recording holds for it, by the query's place
   * in the recording; as recorded when not named.
   */
  readonly edit?: (lines: ReadonlyArray<Played>, query: number) => ReadonlyArray<Played>;
  /**
   * The start each query plays for, from the one the recording holds for it, by the query's place
   * in the recording, as for a Turn on a new query after a change of the Permission Mode or a pick
   * set back to Default; as recorded when not named.
   */
  readonly startedWith?: (start: QueryStart, query: number) => QueryStart;
  /**
   * Whether a query whose lines are played ends there, as Claude Code's process when it stops by
   * itself; else one that began its conversation waits for a next message, as Claude Code's process
   * does, and plays for it the next recorded query that resumes that conversation, or fails.
   */
  readonly endsAtItsEnd?: boolean;
}

/**
 * An Agent SDK that plays the recording with that name, as "The form of a recording" in
 * `recordings/README.md` says, or as `playback` changes it. A test reads the names the Harness
 * Adapter gave Claude Code's conversations from here, never from Claude Code's files.
 */
export const replayRecording = (name: string, playback: PlaybackOptions = {}): Playback => {
  const { asked, ...recorded } = recordedOf(readRecording(name));
  const titleCalls = recorded.titleCalls.map(asAskedNow);
  const queries = recorded.queries.map((query, place) => ({
    start: playback.startedWith?.(startedNow(query.start), place) ?? startedNow(query.start),
    entries: playback.edit?.(query.entries, place) ?? query.entries,
  }));
  const counted = { started: 0, ended: 0 };
  let programsInstalled = 1;
  // A query that never began its conversation ends, as Claude Code does when it cannot resume
  // one (`conversation-gone.jsonl`, #89).
  const endsHere = (played: ReadonlyArray<Played>) =>
    playback.endsAtItsEnd === true || conversationOf(played) === null;
  const titleCallsMadeByAsked = new Map<string, number>();
  const { names, namesUpTo, note } = namesNoted();
  const conversationsHeld = new Set(
    queries.flatMap(({ entries }) => conversationOf(entries) ?? []),
  );
  const foldersRunIn = new Map<string, Set<string | undefined>>();
  const titlesKept = new Map<string, string>();
  // Where a recorded query resumed at a handed-in message, the playback resumes it at the id the
  // test handed that message in under (`slash-rename.jsonl`, #72).
  const handedInAs = new Map<string, string>();
  const asPlayed = (start: QueryStart): QueryStart =>
    start.resumeSessionAt === null
      ? start
      : {
          ...start,
          resumeSessionAt: handedInAs.get(start.resumeSessionAt) ?? start.resumeSessionAt,
        };
  const keepTitleOf = (place: number) => {
    const asRecorded = recorded.queries[place]?.entries ?? [];
    const conversation = conversationOf(asRecorded);
    const title = titlesAnnounced(asRecorded).at(-1);
    if (conversation !== null && title !== undefined) {
      titlesKept.set(conversation, title);
    }
  };
  return {
    names,
    namesUpTo,
    queries: () => ({ ...counted }),
    replaceProgram: () => {
      programsInstalled += 1;
    },
    readTitle: ({ sessionId }) => Effect.sync(() => titlesKept.get(sessionId) ?? null),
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
        titlesKept.set(sessionId, title);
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
    startUp: () =>
      asked === undefined
        ? Effect.fail(
            new AgentSdkFailed({ message: `The recording ${name} holds no start-up answer.` }),
          )
        : Effect.as(Effect.sleep(Duration.millis(asked.t)), asked.startUp),
    query: Effect.fnUntraced(function* ({ options, prompt }: QueryParams) {
      const start = startOf(options);
      const place = queries.findIndex(
        (recorded) => startMatchedOn(asPlayed(recorded.start)) === startMatchedOn(start),
      );
      let lines = queries[place]?.entries;
      if (lines === undefined) {
        return yield* new AgentSdkFailed({
          message: `The recording ${name} has no query that resumes ${JSON.stringify(start)}.`,
        });
      }
      counted.started += 1;
      const startedFrom = programsInstalled;
      keepTitleOf(place);
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          counted.ended += 1;
        }),
      );
      const conversation = conversationOf(lines);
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
      const announcements = yield* Queue.unbounded<SDKMessage>();
      const callsMade: Array<Call> = [];
      let callsTaken = 0;
      let playingAt = 0;
      const stoppedWithoutInterruptAhead = yield* Deferred.make<void>();
      const interruptAhead = () =>
        (lines ?? [])
          .slice(playingAt)
          .some((entry) => "call" in entry && entry.call === "interrupt");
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
      let time = recordedTime();
      let takenAhead: IteratorResult<SDKUserMessage> | undefined;
      const nextHandedIn = () => {
        const ahead = takenAhead;
        takenAhead = undefined;
        return ahead === undefined ? handedIn.next() : Promise.resolve(ahead);
      };
      const takeHandedIn = (recorded: SDKUserMessage) =>
        Effect.flatMap(
          Effect.promise(nextHandedIn),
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
            return Effect.sync(() => {
              replace(recorded.uuid, message?.uuid);
              if (recorded.uuid !== undefined && message?.uuid !== undefined) {
                handedInAs.set(recorded.uuid, message.uuid);
              }
            });
          },
        );
      const answeredLater = new Set(
        queries.flatMap(({ entries }) =>
          entries.flatMap((entry) => ("answered" in entry ? [entry.answered] : [])),
        ),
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
      const giveUpAsksOf = (agentId: string) =>
        Effect.sync(() => {
          for (const waiting of asksWaitingByToolUse.values()) {
            if (waiting.recorded.ask.agentID === agentId) {
              waiting.abort.abort();
            }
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
          time.moveTo(entry.t);
          const place = callsTaken;
          callsTaken += 1;
          return Stream.fromEffectDrain(takeCall(entry.call, place));
        }
        if ("answered" in entry) {
          time.moveTo(entry.t);
          return Stream.fromEffectDrain(answered(entry.answered));
        }
        const wait = time.waitFor(entry.t);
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
      let playing = place;
      const segmentsPlayed: Array<ReadonlyArray<Played>> = [lines];
      const resumedAfter = (at: number) => queryResumingAfter(queries, at);
      const recordedCalls = () =>
        callsOf([...segmentsPlayed, queries[resumedAfter(playing)]?.entries ?? []]);
      const callWhereRecorded = (madeNow: SettingCall) =>
        Effect.suspend(() => {
          const next = recordedCalls()[callsMade.length];
          return typeof next === "object" && Object.keys(next)[0] === Object.keys(madeNow)[0]
            ? call(madeNow)
            : Effect.void;
        });
      const playLines = (
        played: ReadonlyArray<Played>,
      ): Stream.Stream<SDKMessage, AgentSdkFailed> =>
        Stream.fromIterable([...played.entries()]).pipe(
          Stream.flatMap(([at, entry]) => {
            playingAt = at;
            return play(entry);
          }),
          Stream.concat(Stream.suspend(() => (endsHere(played) ? Stream.empty : goOn()))),
        );
      const goOn = () =>
        Stream.unwrap(
          Effect.map(Effect.promise(nextHandedIn), (next) => {
            if (next.done === true) {
              return Stream.empty;
            }
            const resumes = resumedAfter(playing);
            const resuming = queries[resumes]?.entries;
            if (resuming === undefined) {
              return Stream.fail(
                new AgentSdkFailed({
                  message: `The recording ${name} had played its query and was handed ${JSON.stringify(next.value.message.content)}.`,
                }),
              );
            }
            takenAhead = next;
            playing = resumes;
            lines = resuming;
            segmentsPlayed.push(resuming);
            time = recordedTime();
            keepTitleOf(resumes);
            return playLines(resuming);
          }),
        );
      return {
        startUpAnswer: Effect.sync(() => startedUp),
        messages: playLines(lines).pipe(
          Stream.interruptWhen(Deferred.await(stoppedWithoutInterruptAhead)),
          Stream.merge(Stream.fromQueue(announcements), { haltStrategy: "left" }),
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
        setModel: (model: string) => callWhereRecorded({ setModel: model }),
        applyFlagSettings: ({ effortLevel }) =>
          callWhereRecorded({ applyFlagSettings: { effortLevel } }),
        programReplaced: Effect.sync(() => programsInstalled !== startedFrom),
        renameSession: (title: string, conversationId: string) =>
          Effect.flatMap(
            renameTaken(title, conversationId, conversationOf(lines ?? [])),
            (announced) =>
              Effect.sync(() => {
                note({ conversation: conversationId, name: title, how: "handedToQuery" });
                titlesKept.set(conversationId, title);
                Queue.offerAllUnsafe(announcements, announced);
              }),
          ),
        stopTask: (taskId: string) =>
          Effect.andThen(call({ stopTask: taskId }), giveUpAsksOf(taskId)),
      } satisfies AgentQuery;
    }),
  };
};
