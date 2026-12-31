import { connectToHost } from "@dm-bench/core/client";
import type { HostClient } from "@dm-bench/core/client";
import { databaseFileName, startHost } from "@dm-bench/core/host";
import type { HostModule, RunningHost } from "@dm-bench/core/host";
import { SessionItemId } from "@dm-bench/core/shapes";
import type { SessionId, SessionItem, SessionUpdate } from "@dm-bench/core/shapes";
import { NodeFileSystem } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import {
  Clock,
  DateTime,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  Option,
  Queue,
  Redacted,
  Scope,
  Stream,
} from "effect";
import { TestClock } from "effect/testing";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";

import type { AgentSdk } from "./host.ts";
import {
  readRecording,
  recordedMessages,
  recordedSettings,
  replayRecording,
} from "./recordings.ts";
import { adapterWithoutTrust, withAdapter } from "./test-support/adapters.ts";

const access = Redacted.make("the-windows-access-for-this-test");
const folder = "/Users/someone/code/app";
const plainTextAnswer = "plain-text-answer";
const secondTurn = "second-turn";
const stoppedTurn = "stopped-turn";
const continuedTurn = "continued-turn";

const throwawayDataFolder = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.makeTempDirectoryScoped({ prefix: "dm-bench-cut-turns-test-" });
}).pipe(Effect.provide(NodeFileSystem.layer));

const hostOn = (dataFolder: string, sdk: AgentSdk, change?: (module: HostModule) => HostModule) =>
  startHost({ dataFolder, port: 0, access, modules: [adapterWithoutTrust(sdk, change)] });

/** Names `place` in the first start that resumes a conversation, which the Host's starts never do. */
const resumingAt = (place: string) => (module: HostModule) => {
  let named = false;
  return withAdapter(module, (adapter) => ({
    ...adapter,
    runTurn: (start, inputs) => {
      if (named || start.resume === null) {
        return adapter.runTurn(start, inputs);
      }
      named = true;
      return adapter.runTurn({ ...start, resume: { ...start.resume, resumeAt: place } }, inputs);
    },
  }));
};

// The connection's pings and time limits run on real time, as they do in the Window.
const connect = (host: RunningHost) => TestClock.withLive(connectToHost({ url: host.url, access }));

const numberOf = (update: SessionUpdate): number =>
  update._tag === "WholeSession" ? update.session.newestChange : update.number;

const wholeOf = (client: HostClient, sessionId: SessionId) =>
  Effect.map(client.OpenSession({ sessionId }).pipe(Stream.runHead), Option.getOrThrow);

const itemsIn = (updates: ReadonlyArray<SessionUpdate>) =>
  new Map(updates.flatMap((update) => update.items).map((item) => [item.id, item]));

const turnsIn = (updates: ReadonlyArray<SessionUpdate>) =>
  new Map(updates.flatMap((update) => update.turns).map((turn) => [turn.id, turn]));

const playUntil = Effect.fnUntraced(function* (
  client: HostClient,
  sessionId: SessionId,
  until: (received: ReadonlyArray<SessionUpdate>) => boolean = () => false,
) {
  const queue = yield* Queue.unbounded<SessionUpdate>();
  yield* client.OpenSession({ sessionId }).pipe(
    Stream.runForEach((update) => Queue.offer(queue, update)),
    Effect.forkScoped,
  );
  const received: Array<SessionUpdate> = [];
  const takeUpTo = Effect.fnUntraced(function* (number: number) {
    while (received.length === 0 || numberOf(received.at(-1) ?? received[0]!) < number) {
      received.push(yield* Queue.take(queue));
    }
  });
  const newest = Effect.map(wholeOf(client, sessionId), numberOf);
  yield* takeUpTo(yield* newest);
  const allEnded = () => {
    const turns = [...turnsIn(received).values()];
    return turns.length > 0 && turns.every((turn) => turn.end !== null);
  };
  while (!allEnded() && !until(received)) {
    yield* TestClock.adjust("100 millis");
    yield* takeUpTo(yield* newest);
  }
  return received;
});

const startSession = (client: HostClient, recording: string) =>
  Effect.gen(function* () {
    const project = yield* client.ProjectForFolder({ folder });
    const { id } = yield* client.StartSession({ projectId: project.id });
    const { permissionMode, plan } = recordedSettings(recording);
    yield* client.ChangeSessionSettings({ sessionId: id, permissionMode, plan });
    return id;
  });

const send = (client: HostClient, sessionId: SessionId, text: string) =>
  Effect.gen(function* () {
    const itemId = SessionItemId.make(randomUUID());
    yield* client.SendMessage({ sessionId, itemId, text });
    return itemId;
  });

// Stops the Host, moving the clock on while it stops, as Claude Code's answer to the stop
// passes on it. A recording made without a stop gives no answer to it and needs no time, and
// its Host is stopped with the clock standing, so that its Turn does not go on meanwhile.
const stopHostMovingClock = Effect.fnUntraced(function* (run: Scope.Closeable) {
  const stopping = yield* Effect.forkChild(Scope.close(run, Exit.void));
  while (stopping.pollUnsafe() === undefined) {
    yield* TestClock.adjust("100 millis");
  }
});

const answerOpen = (received: ReadonlyArray<SessionUpdate>) =>
  [...itemsIn(received).values()].some(
    (item) => item.content._tag === "AnswerText" && item.closing === null,
  );

const textOf = (item: SessionItem | undefined): string | undefined =>
  item?.content._tag === "AnswerText" ? item.content.text : undefined;

const delivered = (name: string): ReadonlyArray<SDKMessage> =>
  readRecording(name).flatMap((entry) => ("out" in entry ? [entry.out] : []));

const conversationOf = (name: string) =>
  delivered(name).flatMap((message) =>
    message.type === "system" && message.subtype === "init" ? [message.session_id] : [],
  )[0];

const resumedAt = (name: string): ReadonlyArray<string | null> =>
  readRecording(name).flatMap((entry) => ("query" in entry ? [entry.query.resumeSessionAt] : []));

interface QueryNoted {
  readonly resume: string | undefined;
  readonly resumeSessionAt: string | undefined;
  readonly title: string | undefined;
}

const noting = (sdk: AgentSdk, refused?: string, words?: string) => {
  const queries: Array<QueryNoted> = [];
  const happened: Array<string> = [];
  const noted: AgentSdk = {
    startUp: sdk.startUp,
    queryOnce: sdk.queryOnce,
    renameSession: sdk.renameSession,
    readTitle: sdk.readTitle,
    query: (params) =>
      Effect.gen(function* () {
        const { resume, resumeSessionAt, title } = params.options;
        queries.push({ resume, resumeSessionAt, title });
        yield* Effect.addFinalizer(() => Effect.sync(() => happened.push("query ended")));
        const running =
          refused !== undefined && resumeSessionAt === refused
            ? refusing(words ?? `No message found with message.uuid of: ${refused}`)
            : yield* sdk.query(params);
        return {
          ...running,
          interrupt: Effect.andThen(
            Effect.sync(() => happened.push("interrupt")),
            running.interrupt,
          ),
        };
      }),
  };
  return { sdk: noted, queries, happened };
};

// An error result before Claude Code's start, with no other message, as Claude Code 2.1.358
// gave its refusal to resume at a place its conversation does not hold on 27 December 2026,
// written here from the result of a recording.
const refusing = (words: string) => {
  const template = delivered("failing-turn").find((message) => message.type === "result");
  if (template?.type !== "result" || template.subtype !== "success") {
    throw new Error("failing-turn holds no result to write the refusal from");
  }
  const { result: _result, is_error: _isError, ...rest } = template;
  const refusal: SDKMessage = {
    ...rest,
    subtype: "error_during_execution" as const,
    is_error: true,
    errors: [words],
  };
  return {
    startUpAnswer: Effect.succeedNone,
    messages: Stream.make(refusal),
    interrupt: Effect.void,
    setPermissionMode: () => Effect.void,
    setModel: () => Effect.void,
    applyFlagSettings: () => Effect.void,
    programReplaced: Effect.succeed(false),
    stopTask: () => Effect.void,
    renameSession: () => Effect.void,
  };
};

// The Agent SDK, whose messages stay open after its result, as Claude Code's do while it waits
// for more, and end, as the Agent SDK's do once Claude Code's process has ended, only once the
// gate opens.
const endingWhenTold = (sdk: AgentSdk, gate: Deferred.Deferred<void>): AgentSdk => ({
  ...sdk,
  query: (params) =>
    Effect.map(sdk.query(params), (running) => ({
      ...running,
      messages: running.messages.pipe(
        Stream.concat(Stream.never),
        Stream.ensuring(Deferred.await(gate)),
      ),
    })),
});

// Claude Code's query answers a name handed to it only once the gate opens.
const renamingWhenTold = (sdk: AgentSdk, gate: Deferred.Deferred<void>): AgentSdk => ({
  ...sdk,
  query: (params) =>
    Effect.map(sdk.query(params), (running) => ({
      ...running,
      renameSession: (title: string, conversationId: string) =>
        Effect.andThen(Deferred.await(gate), running.renameSession(title, conversationId)),
    })),
});

const placesKept = (dataFolder: string) => {
  const db = new DatabaseSync(join(dataFolder, databaseFileName), { readOnly: true });
  try {
    return db
      .prepare("SELECT resume_at FROM harness_conversations")
      .all()
      .map((row) => row["resume_at"]);
  } finally {
    db.close();
  }
};

/**
 * A Session's first Turn on one recorded conversation; its next, resuming at a place that is gone,
 * goes on afresh on another, while a name is handed to it, which Claude Code's query answers at
 * once or, with `afterTheTurn`, once the Turn has ended; then the idle time ends the stream.
 */
const namedAfterARefusedResume = Effect.fnUntraced(function* (
  afterTheTurn: boolean,
  meanwhile: (
    client: HostClient,
    sessionId: SessionId,
    playback: ReturnType<typeof replayRecording>,
  ) => Effect.Effect<void> = () => Effect.void,
) {
  const dataFolder = yield* throwawayDataFolder;
  const [task = ""] = recordedMessages(plainTextAnswer);
  const [first = ""] = recordedMessages(secondTurn);
  const stale = randomUUID();
  const sessionId = yield* Effect.scoped(
    Effect.gen(function* () {
      const client = yield* connect(yield* hostOn(dataFolder, replayRecording(plainTextAnswer)));
      const sessionId = yield* startSession(client, plainTextAnswer);
      yield* send(client, sessionId, task);
      yield* playUntil(client, sessionId);
      return sessionId;
    }),
  );
  const gate = yield* Deferred.make<void>();
  if (!afterTheTurn) {
    yield* Deferred.succeed(gate, undefined);
  }
  const playback = replayRecording(secondTurn);
  const watched = noting(renamingWhenTold(playback, gate), stale);
  const client = yield* connect(yield* hostOn(dataFolder, watched.sdk, resumingAt(stale)));

  yield* send(client, sessionId, first);
  yield* client.RenameSession({ sessionId, title: "Our own name" });
  yield* meanwhile(client, sessionId, playback);
  const after = yield* playUntil(client, sessionId);
  yield* Deferred.succeed(gate, undefined);
  const named = yield* playback.namesUpTo(2);
  yield* client.DescribeHost();
  yield* TestClock.adjust("35 minutes");
  yield* client.DescribeHost();
  yield* TestClock.adjust("1 minute");
  return {
    afresh: conversationOf(secondTurn) ?? null,
    named,
    names: [...playback.names],
    turns: [...turnsIn(after).values()].map((turn) => turn.conversation.conversationId),
  };
});

describe("a Turn cut by the Host's stop in the Claude Code Harness Adapter", () => {
  it.effect(
    "the Host's stop interrupts Claude Code as the user's stop does; the cut Turn keeps what Claude Code wrote, is ended as cut at the next start, and the next message resumes at the conversation's end, where Claude Code noted the interruption, knowing it",
    () =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        const [task = "", next = ""] = recordedMessages(stoppedTurn);
        const watched = noting(replayRecording(stoppedTurn));
        const run = yield* Scope.make();
        const client = yield* connect(
          yield* hostOn(dataFolder, watched.sdk).pipe(Scope.provide(run)),
        );
        yield* client.ChangeBenchSettings({ continueCutTurns: false });
        const sessionId = yield* startSession(client, stoppedTurn);
        yield* send(client, sessionId, task);
        yield* playUntil(client, sessionId, answerOpen);

        yield* stopHostMovingClock(run);
        const happenedAtTheStop = [...watched.happened];
        const back = yield* connect(yield* hostOn(dataFolder, watched.sdk));
        const cut = yield* wholeOf(back, sessionId);
        yield* send(back, sessionId, next);
        const after = yield* playUntil(back, sessionId);

        assert.deepStrictEqual(happenedAtTheStop, ["interrupt", "query ended"]);
        assert.deepStrictEqual(
          cut.items.map((item) => [item.content._tag, item.closing]),
          [
            ["UserMessage", "completed"],
            ["AnswerText", "interrupted"],
          ],
        );
        assert.include(textOf(cut.items[1]), "eight\nnine");
        assert.strictEqual(cut.turns[0]?.end?.reason, "hostStopped");
        // The usage Claude Code reported at its result after the interrupt is kept.
        assert.isNotNull(cut.turns[0]?.usage ?? null);
        const [stopped, answered] = [...turnsIn(after).values()];
        assert.deepStrictEqual(
          [stopped?.end?.reason, answered?.end?.reason],
          ["hostStopped", "completed"],
        );
        assert.deepStrictEqual(answered?.conversation, stopped?.conversation);
        assert.deepStrictEqual(
          watched.queries.map(({ resume, resumeSessionAt }) => ({ resume, resumeSessionAt })),
          [
            { resume: undefined, resumeSessionAt: undefined },
            { resume: conversationOf(stoppedTurn), resumeSessionAt: undefined },
          ],
        );
        // Claude Code knew that it had been stopped.
        assert.strictEqual(textOf([...itemsIn(after).values()].at(-1)), "yes");
      }),
  );

  it.effect(
    "a first Turn cut before Claude Code settled a place leaves the conversation it began, with no place in it, which the next message resumes at its end",
    () =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        const [first = "", second = ""] = recordedMessages(secondTurn);
        const watched = noting(replayRecording(secondTurn));
        const run = yield* Scope.make();
        const client = yield* connect(
          yield* hostOn(dataFolder, watched.sdk).pipe(Scope.provide(run)),
        );
        yield* client.ChangeBenchSettings({ continueCutTurns: false });
        const sessionId = yield* startSession(client, secondTurn);
        const taken = yield* send(client, sessionId, first);
        yield* playUntil(
          client,
          sessionId,
          (received) => itemsIn(received).get(taken)?.closing === "completed",
        );

        yield* Scope.close(run, Exit.void);
        const placesAtTheCut = placesKept(dataFolder);
        const back = yield* connect(yield* hostOn(dataFolder, watched.sdk));
        const cut = yield* wholeOf(back, sessionId);
        yield* send(back, sessionId, second);
        const after = yield* playUntil(back, sessionId);

        assert.deepStrictEqual(placesAtTheCut, [null]);
        assert.isString(placesKept(dataFolder)[0]);
        const conversation = conversationOf(secondTurn);
        assert.strictEqual(cut.turns[0]?.conversation.conversationId, conversation);
        assert.deepStrictEqual(
          watched.queries.map(({ resume, resumeSessionAt }) => ({ resume, resumeSessionAt })),
          [
            { resume: undefined, resumeSessionAt: undefined },
            { resume: conversation, resumeSessionAt: undefined },
          ],
        );
        const turns = [...turnsIn(after).values()];
        assert.deepStrictEqual(
          turns.map((turn) => turn.end?.reason),
          ["hostStopped", "completed"],
        );
        assert.deepStrictEqual(turns[1]?.conversation, turns[0]?.conversation);
      }),
  );

  it.effect(
    "a first Turn cut while its command ran goes on by itself at the next start, where Claude Code resumes the conversation at its end, at no place and with no message of the user's",
    () =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        const [first = ""] = recordedMessages(continuedTurn);
        const watched = noting(
          replayRecording(continuedTurn, {
            startedWith: (start) => ({ ...start, model: "default" }),
          }),
        );
        const run = yield* Scope.make();
        const client = yield* connect(
          yield* hostOn(dataFolder, watched.sdk).pipe(Scope.provide(run)),
        );
        const sessionId = yield* startSession(client, continuedTurn);
        yield* send(client, sessionId, first);
        yield* playUntil(client, sessionId, (received) =>
          [...itemsIn(received).values()].some(({ content }) => content._tag === "ToolCall"),
        );

        yield* stopHostMovingClock(run);
        const back = yield* connect(yield* hostOn(dataFolder, watched.sdk));
        const after = yield* playUntil(
          back,
          sessionId,
          (received) =>
            turnsIn(received).size === 2 &&
            ![...turnsIn(received).values()].some(({ end }) => end === null),
        );

        const items = [...itemsIn(after).values()];
        assert.deepStrictEqual(
          watched.queries.map(({ resume, resumeSessionAt }) => ({ resume, resumeSessionAt })),
          [
            { resume: undefined, resumeSessionAt: undefined },
            { resume: conversationOf(continuedTurn), resumeSessionAt: undefined },
          ],
        );
        assert.deepStrictEqual(
          [...turnsIn(after).values()].map((turn) => turn.end?.reason),
          ["hostStopped", "completed"],
        );
        assert.lengthOf(
          items.filter(({ content }) => content._tag === "UserMessage"),
          1,
        );
        assert.lengthOf(
          items.filter(({ content }) => content._tag === "ContinuationMessage"),
          1,
        );
      }),
  );

  it.effect(
    "a later Turn cut after Claude Code delivered its answer but before its result leaves the place the Turn before settled in the database; the next message names none and resumes the conversation at its end",
    () =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        const [first = "", second = ""] = recordedMessages(secondTurn);
        const watched = noting(replayRecording(secondTurn));
        const run = yield* Scope.make();
        const client = yield* connect(
          yield* hostOn(dataFolder, watched.sdk).pipe(Scope.provide(run)),
        );
        yield* client.ChangeBenchSettings({ continueCutTurns: false });
        const sessionId = yield* startSession(client, secondTurn);
        yield* send(client, sessionId, first);
        yield* playUntil(client, sessionId);
        const secondId = yield* send(client, sessionId, second);
        // Claude Code delivered its answer, which it writes to its file only with its result.
        const cutAt = yield* playUntil(
          client,
          sessionId,
          (received) =>
            itemsIn(received).get(secondId)?.rawId !== null &&
            [...itemsIn(received).values()].some(
              (item) =>
                item.content._tag === "AnswerText" &&
                item.turnId === itemsIn(received).get(secondId)?.turnId,
            ),
        );

        yield* Scope.close(run, Exit.void);
        const keptAtTheCut = placesKept(dataFolder);
        const back = yield* connect(yield* hostOn(dataFolder, watched.sdk));
        yield* send(back, sessionId, second);
        const after = yield* playUntil(back, sessionId);

        assert.isTrue(
          [...turnsIn(cutAt).values()].every((turn, index) => index === 0 || turn.end === null),
        );
        const settled = resumedAt(secondTurn)[1];
        assert.isString(settled);
        assert.deepStrictEqual(keptAtTheCut, [settled]);
        assert.deepStrictEqual(
          watched.queries.map(({ resume, resumeSessionAt }) => ({ resume, resumeSessionAt })),
          [
            { resume: undefined, resumeSessionAt: undefined },
            { resume: conversationOf(secondTurn), resumeSessionAt: undefined },
          ],
        );
        assert.deepStrictEqual(
          [...turnsIn(after).values()].map((turn) => turn.end?.reason),
          ["completed", "hostStopped", "completed"],
        );
      }),
  );

  it.effect(
    "a Turn whose start names a place Claude Code refuses, as one it never wrote, goes on in a new Harness Conversation of the Session with the message, the Turns before keep theirs, and the next message resumes the new one",
    () =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        // The first Turn on one recorded conversation, the Turn afresh on another.
        const [first = ""] = recordedMessages(secondTurn);
        const [task = ""] = recordedMessages(plainTextAnswer);
        const stale = randomUUID();
        const sessionId = yield* Effect.scoped(
          Effect.gen(function* () {
            const client = yield* connect(yield* hostOn(dataFolder, replayRecording(secondTurn)));
            const sessionId = yield* startSession(client, secondTurn);
            yield* send(client, sessionId, first);
            yield* playUntil(client, sessionId);
            return sessionId;
          }),
        );
        const watched = noting(replayRecording(plainTextAnswer), stale);

        const client = yield* connect(yield* hostOn(dataFolder, watched.sdk, resumingAt(stale)));
        const messageId = yield* send(client, sessionId, task);
        const after = yield* playUntil(client, sessionId);
        yield* TestClock.adjust("35 minutes");
        const again = yield* Effect.exit(send(client, sessionId, task));
        const reopened = yield* wholeOf(client, sessionId);

        const [refused, afresh, later] = watched.queries;
        assert.deepStrictEqual(
          [refused, afresh].map((query) => [query?.resume, query?.resumeSessionAt]),
          [
            [conversationOf(secondTurn), stale],
            [undefined, undefined],
          ],
        );
        assert.isString(afresh?.title);
        const [before, cut] = [...turnsIn(after).values()];
        assert.deepStrictEqual([before?.end?.reason, cut?.end?.reason], ["completed", "completed"]);
        for (const turns of [[before, cut], reopened.turns.slice(0, 2)]) {
          assert.deepStrictEqual(
            turns.map((turn) => turn?.conversation.conversationId),
            [conversationOf(secondTurn), conversationOf(plainTextAnswer)],
          );
          assert.notStrictEqual(turns[0]?.conversation.id, turns[1]?.conversation.id);
        }
        // Claude Code took the message in the new conversation and sent its copy back.
        const message = itemsIn(after).get(messageId);
        assert.deepStrictEqual([message?.turnId, message?.rawId], [cut?.id, messageId]);
        assert.strictEqual(later?.resume, conversationOf(plainTextAnswer));
        assert.isUndefined(later?.resumeSessionAt);
        assert.isTrue(Exit.isSuccess(again));
      }),
  );

  it.effect(
    "a name Claude Code writes, after a refused resume, into the new Harness Conversation before DM Bench has recorded it is kept as that conversation's once it is, so that nothing is written into its file once the idle time has ended the stream",
    () =>
      Effect.gen(function* () {
        const { afresh, named, names, turns } = yield* namedAfterARefusedResume(false);

        assert.deepStrictEqual(turns, [conversationOf(plainTextAnswer) ?? null, afresh]);
        assert.deepStrictEqual(
          named.map(({ conversation, how }) => [how, conversation]),
          [
            ["startedWith", afresh],
            ["handedToQuery", afresh],
          ],
        );
        assert.deepStrictEqual(names, named);
      }),
  );

  it.effect(
    "before DM Bench has recorded the new Harness Conversation of a refused resume, a name Claude Code wrote into it is not handed again, and a rename back to the old conversation's name is",
    () =>
      Effect.gen(function* () {
        const { afresh, names } = yield* namedAfterARefusedResume(
          false,
          Effect.fnUntraced(function* (client, sessionId, playback) {
            yield* TestClock.adjust("600 millis");
            const [startedWith] = yield* playback.namesUpTo(2);
            yield* client.RenameSession({ sessionId, title: "Our own name" });
            yield* client.RenameSession({ sessionId, title: startedWith?.name ?? "" });
            yield* playback.namesUpTo(3);
          }, Effect.orDie),
        );
        const old = names[0]?.name;

        assert.deepStrictEqual(
          names.map(({ conversation, how, name }) => [how, conversation, name]),
          [
            ["startedWith", afresh, old],
            ["handedToQuery", afresh, "Our own name"],
            ["handedToQuery", afresh, old],
          ],
        );
      }),
  );

  it.effect(
    "a name Claude Code writes, after a refused resume, into the new Harness Conversation once DM Bench has recorded it is kept as that conversation's, so that nothing is written into its file once the idle time has ended the stream",
    () =>
      Effect.gen(function* () {
        const { afresh, named, names, turns } = yield* namedAfterARefusedResume(true);

        assert.deepStrictEqual(turns, [conversationOf(plainTextAnswer) ?? null, afresh]);
        assert.deepStrictEqual(
          named.map(({ conversation, how }) => [how, conversation]),
          [
            ["startedWith", afresh],
            ["handedToQuery", afresh],
          ],
        );
        assert.deepStrictEqual(names, named);
      }),
  );

  it.effect(
    "a failure before Claude Code's start that is not its refusal of the place, even one that names it, ends the Turn as failed in Claude Code's words, and the message goes to no new conversation",
    () =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        const [task = ""] = recordedMessages(plainTextAnswer);
        const stale = randomUUID();
        const sessionId = yield* Effect.scoped(
          Effect.gen(function* () {
            const client = yield* connect(
              yield* hostOn(dataFolder, replayRecording(plainTextAnswer)),
            );
            const sessionId = yield* startSession(client, plainTextAnswer);
            yield* send(client, sessionId, task);
            yield* playUntil(client, sessionId);
            return sessionId;
          }),
        );
        const words = `Could not load the session at ${stale}: the file is locked.`;
        const watched = noting(replayRecording(plainTextAnswer), stale, words);

        const client = yield* connect(yield* hostOn(dataFolder, watched.sdk, resumingAt(stale)));
        yield* send(client, sessionId, task);
        const after = yield* playUntil(client, sessionId);

        assert.lengthOf(watched.queries, 1);
        const failed = [...turnsIn(after).values()][1];
        assert.deepStrictEqual([failed?.end?.reason, failed?.end?.message], ["failed", words]);
      }),
  );

  it.effect(
    "the Host's stop hands no stop to a Turn whose end is saved while Claude Code's process still ends, and waits for it",
    () =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        const [task = ""] = recordedMessages(plainTextAnswer);
        const gate = yield* Deferred.make<void>();
        const watched = noting(endingWhenTold(replayRecording(plainTextAnswer), gate));
        const run = yield* Scope.make();
        const client = yield* connect(
          yield* hostOn(dataFolder, watched.sdk).pipe(Scope.provide(run)),
        );
        const sessionId = yield* startSession(client, plainTextAnswer);
        yield* send(client, sessionId, task);
        yield* playUntil(client, sessionId);

        const stopping = yield* Effect.forkChild(Scope.close(run, Exit.void));
        yield* TestClock.adjust("1 second");
        const beforeTheEnd = stopping.pollUnsafe();
        yield* Deferred.succeed(gate, undefined);
        yield* Fiber.await(stopping);

        assert.isUndefined(beforeTheEnd);
        assert.deepStrictEqual(watched.happened, ["query ended"]);
      }),
  );

  it.effect(
    "a cut Turn that the user saw running after its last saved activity ends after that sight, so that the Session's row is marked for the cut",
    () =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        const [task = ""] = recordedMessages(plainTextAnswer);
        const run = yield* Scope.make();
        const client = yield* connect(
          yield* hostOn(dataFolder, replayRecording(plainTextAnswer)).pipe(Scope.provide(run)),
        );
        const sessionId = yield* startSession(client, plainTextAnswer);
        yield* send(client, sessionId, task);
        yield* playUntil(client, sessionId, answerOpen);
        yield* client.TellSessionSeen({ sessionId, endedTurn: null });

        yield* Scope.close(run, Exit.void);
        const back = yield* connect(yield* hostOn(dataFolder, replayRecording(plainTextAnswer)));
        const listed = yield* back.OpenList().pipe(Stream.runHead, Effect.map(Option.getOrThrow));

        const row =
          listed._tag === "WholeList"
            ? listed.projects
                .flatMap(({ sessions }) => sessions)
                .find((one) => one.id === sessionId)
            : undefined;
        assert.strictEqual(row?.turnEnd?.reason, "hostStopped");
        assert.isTrue(
          row?.turnEnd !== null &&
            row?.turnEnd !== undefined &&
            row.lastSeen !== null &&
            DateTime.isGreaterThan(row.turnEnd.at, row.lastSeen),
        );
      }),
  );

  it.effect(
    "a cut Turn ends where its last activity was saved, not when the Host started again hours later, and the Session's row tells that end",
    () =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        const [task = ""] = recordedMessages(plainTextAnswer);
        const run = yield* Scope.make();
        const client = yield* connect(
          yield* hostOn(dataFolder, replayRecording(plainTextAnswer)).pipe(Scope.provide(run)),
        );
        const sessionId = yield* startSession(client, plainTextAnswer);
        yield* send(client, sessionId, task);
        yield* playUntil(client, sessionId, answerOpen);
        const stoppedAt = yield* Clock.currentTimeMillis;

        yield* Scope.close(run, Exit.void);
        yield* TestClock.adjust(Duration.hours(3));
        const back = yield* connect(yield* hostOn(dataFolder, replayRecording(plainTextAnswer)));
        const cut = yield* wholeOf(back, sessionId);
        const listed = yield* back.OpenList().pipe(Stream.runHead, Effect.map(Option.getOrThrow));

        const turn = cut.turns[0];
        const endedAt =
          turn?.end === null || turn === undefined ? -1 : DateTime.toEpochMillis(turn.end.at);
        assert.strictEqual(turn?.end?.reason, "hostStopped");
        assert.isAtLeast(
          endedAt,
          turn === undefined ? Infinity : DateTime.toEpochMillis(turn.startedAt),
        );
        assert.isAtMost(endedAt, stoppedAt + 1000);
        const row =
          listed._tag === "WholeList"
            ? listed.projects
                .flatMap(({ sessions }) => sessions)
                .find((one) => one.id === sessionId)
            : undefined;
        assert.strictEqual(
          row?.turnEnd === null || row === undefined ? -1 : DateTime.toEpochMillis(row.turnEnd.at),
          endedAt,
        );
      }),
  );
});
