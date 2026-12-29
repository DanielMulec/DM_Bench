import { connectToHost } from "@dm-bench/core/client";
import type { HostClient } from "@dm-bench/core/client";
import { startHost } from "@dm-bench/core/host";
import type { RunningHost } from "@dm-bench/core/host";
import { SessionItemId } from "@dm-bench/core/shapes";
import type { SessionId, SessionItem, WholeSession } from "@dm-bench/core/shapes";
import { NodeFileSystem } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { Deferred, Effect, FileSystem, Option, Redacted, Stream } from "effect";
import { TestClock } from "effect/testing";
import { randomUUID } from "node:crypto";

import { AgentSdkFailed } from "./agent-sdk.ts";
import { claudeCodeAdapter } from "./host.ts";
import type { AgentSdk } from "./host.ts";
import { recordedMessages, replayRecording } from "./recordings.ts";
import type { PlaybackOptions } from "./replay/playback.ts";
import type { Played } from "./replay/recorded.ts";
import { withoutTrust } from "./test-support/adapters.ts";

const access = Redacted.make("the-windows-access-for-this-test");

const throwawayDataFolder = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.makeTempDirectoryScoped({ prefix: "dm-bench-commands-test-" });
}).pipe(Effect.provide(NodeFileSystem.layer));

// The connection's pings and time limits run on real time, as they do in the Window.
const connectedOn = (sdk: AgentSdk) =>
  Effect.gen(function* () {
    const host: RunningHost = yield* startHost({
      dataFolder: yield* throwawayDataFolder,
      port: 0,
      access,
      modules: [withoutTrust(claudeCodeAdapter({ sdk }))],
    });
    return yield* TestClock.withLive(connectToHost({ url: host.url, access }));
  });

const startSession = Effect.fnUntraced(function* (client: HostClient) {
  const project = yield* client.ProjectForFolder({ folder: "/Users/someone/code/app" });
  const { id } = yield* client.StartSession({ projectId: project.id });
  return id;
});

const wholeOf = (client: HostClient, sessionId: SessionId) =>
  client.OpenSession({ sessionId }).pipe(
    Stream.runHead,
    Effect.map(Option.getOrThrow),
    Effect.map((update) => (update._tag === "WholeSession" ? update : assert.fail(update._tag))),
  );

const untilEnded = Effect.fnUntraced(function* (
  client: HostClient,
  sessionId: SessionId,
  turns: number,
) {
  for (let step = 0; step <= 600; step += 1) {
    const whole: WholeSession = yield* wholeOf(client, sessionId);
    if (whole.turns.length === turns && whole.turns.every((turn) => turn.end !== null)) {
      return whole;
    }
    yield* TestClock.adjust("100 millis");
  }
  return assert.fail(`The Session did not hold ${turns} ended Turns.`);
});

/**
 * Claude Code's query refuses the first name handed to it only 10 seconds later, after DM Bench
 * gave it up, in the words Claude Code gives once its query is closed.
 */
const refusingTheFirstNameLate = (sdk: AgentSdk): AgentSdk => {
  let tried = 0;
  return {
    ...sdk,
    query: (params) =>
      Effect.map(sdk.query(params), (running) => ({
        ...running,
        renameSession: (title: string, conversationId: string) =>
          Effect.suspend(() => {
            tried += 1;
            return tried > 1
              ? running.renameSession(title, conversationId)
              : Effect.andThen(
                  Effect.sleep("10 seconds"),
                  Effect.fail(
                    new AgentSdkFailed({ message: "Query closed before response received" }),
                  ),
                );
          }),
      })),
  };
};

const sendText = (client: HostClient, sessionId: SessionId, text: string) =>
  client.SendMessage({ sessionId, itemId: SessionItemId.make(randomUUID()), text });

const listedTitle = (client: HostClient, sessionId: SessionId) =>
  client.OpenList().pipe(
    Stream.runHead,
    Effect.map((head) =>
      Option.isSome(head) && head.value._tag === "WholeList"
        ? head.value.projects
            .flatMap(({ sessions }) => sessions)
            .find((row) => row.id === sessionId)?.title
        : undefined,
    ),
  );

const played = Effect.fnUntraced(function* (recording: string, playback: PlaybackOptions = {}) {
  const sdk = replayRecording(recording, playback);
  const client = yield* connectedOn(sdk);
  const sessionId = yield* startSession(client);
  const titles: Array<string | null | undefined> = [];
  for (const [place, text] of recordedMessages(recording).entries()) {
    yield* client.SendMessage({ sessionId, itemId: SessionItemId.make(randomUUID()), text });
    yield* untilEnded(client, sessionId, place + 1);
    titles.push(yield* listedTitle(client, sessionId));
  }
  yield* TestClock.adjust("1 minute");
  return { whole: yield* wholeOf(client, sessionId), titles, names: sdk.names };
});

// Claude Code's message that announces the conversation's title, which the Agent SDK 0.3.357's
// types do not name (`slash-rename.jsonl`).
const isTitleAnnounced = (entry: Played): boolean =>
  "out" in entry &&
  entry.out.type === "system" &&
  String(entry.out.subtype) === "session_title_changed";

const titlesAnnouncedAs = (title: string) => (lines: ReadonlyArray<Played>) =>
  lines.map((entry) =>
    "out" in entry && isTitleAnnounced(entry) ? { ...entry, out: { ...entry.out, title } } : entry,
  );

const answersOf = (whole: WholeSession, turn: number): ReadonlyArray<string> =>
  whole.items.flatMap((item: SessionItem) =>
    item.turnId === whole.turns[turn]?.id && item.content._tag === "AnswerText"
      ? [item.content.text]
      : [],
  );

/**
 * The query's lines with each result without the figures per Model since the result before, as
 * a Claude Code that gives none: the Models of a resumed conversation's Turn are then the ones
 * that answered in it.
 */
const withoutFiguresSinceTheLastResult = (lines: ReadonlyArray<Played>) =>
  lines.map((entry): Played => {
    if (!("out" in entry) || entry.out.type !== "result") {
      return entry;
    }
    const { model_usage_since_last_result: _sinceLast, ...result } = {
      model_usage_since_last_result: undefined,
      ...entry.out,
    };
    return { ...entry, out: result };
  });

describe("Claude Code's /rename", () => {
  it.effect(
    "gives the Session the name Claude Code reports for it, also the one it makes for a /rename without a name, and writes no name back into the conversation",
    () =>
      Effect.gen(function* () {
        const { names, titles } = yield* played("slash-rename");

        assert.deepStrictEqual(titles, [
          "Reply with the single word ok.",
          "Lighthouse notes",
          "lighthouse-notes",
        ]);
        assert.deepStrictEqual(
          names.map(({ how, name }) => [how, name]),
          [["startedWith", "Reply with the single word ok."]],
        );
      }),
  );

  it.effect(
    "renames nothing with a title Claude Code announces at any other time, as its process starts",
    () =>
      Effect.gen(function* () {
        const { names, titles } = yield* played("slash-rename", {
          edit: (lines, query) =>
            query === 0 ? titlesAnnouncedAs("A title of its own")(lines) : lines,
        });

        assert.deepStrictEqual(titles, [
          "Reply with the single word ok.",
          "Lighthouse notes",
          "lighthouse-notes",
        ]);
        assert.notInclude(
          names.map(({ name }) => name),
          "A title of its own",
        );
      }),
  );

  it.effect(
    "takes no name DM Bench hands Claude Code while the command runs as the command's: Claude Code's announcement of it after the command's own leaves the command's name, which is written into the conversation once its stream has ended",
    () =>
      Effect.gen(function* () {
        const handed = "A name DM Bench handed Claude Code";
        const [first = "", rename = ""] = recordedMessages("slash-rename");
        const sdk = replayRecording("slash-rename");
        const client = yield* connectedOn(sdk);
        const sessionId = yield* startSession(client);
        yield* sendText(client, sessionId, first);
        yield* untilEnded(client, sessionId, 1);

        yield* sendText(client, sessionId, rename);
        yield* client.DescribeHost();
        // Past Claude Code's announcement of the command's name, before its result (`slash-rename.jsonl`).
        yield* TestClock.adjust("167 millis");
        const runningThen = yield* wholeOf(client, sessionId);
        yield* client.RenameSession({ sessionId, title: handed });
        yield* sdk.namesUpTo(2);
        yield* untilEnded(client, sessionId, 2);

        const namesAtTheEnd = [...sdk.names];
        yield* TestClock.adjust("35 minutes");
        yield* sdk.namesUpTo(3);

        assert.isNull(runningThen.turns[1]?.end ?? null);
        assert.strictEqual(yield* listedTitle(client, sessionId), "Lighthouse notes");
        assert.deepStrictEqual(
          namesAtTheEnd.map(({ how, name }) => [how, name]),
          [
            ["startedWith", first],
            ["handedToQuery", handed],
          ],
        );
        assert.deepStrictEqual(
          sdk.names.slice(2).map(({ how, name }) => [how, name]),
          [["written", "Lighthouse notes"]],
        );
      }),
  );

  it.effect(
    "takes the command's name where DM Bench handed Claude Code the same name earlier, and another one since",
    () =>
      Effect.gen(function* () {
        const [first = "", rename = ""] = recordedMessages("slash-rename");
        const playback = replayRecording("slash-rename");
        // No title is read from the conversation's file: the command's own announcement must name it.
        const client = yield* connectedOn({ ...playback, readTitle: () => Effect.succeed(null) });
        const sessionId = yield* startSession(client);
        yield* sendText(client, sessionId, first);
        yield* untilEnded(client, sessionId, 1);
        yield* client.RenameSession({ sessionId, title: "Lighthouse notes" });
        yield* playback.namesUpTo(2);
        yield* client.RenameSession({ sessionId, title: "Another name" });
        yield* playback.namesUpTo(3);

        yield* sendText(client, sessionId, rename);
        yield* untilEnded(client, sessionId, 2);

        assert.strictEqual(yield* listedTitle(client, sessionId), "Lighthouse notes");
        assert.deepStrictEqual(
          playback.names.map(({ how }) => how),
          ["startedWith", "handedToQuery", "handedToQuery"],
        );
      }),
  );

  it.effect(
    "takes the command's name where Claude Code refused that name to DM Bench only after DM Bench gave it up",
    () =>
      Effect.gen(function* () {
        const [first = "", rename = ""] = recordedMessages("slash-rename");
        const playback = replayRecording("slash-rename");
        const client = yield* connectedOn({
          ...refusingTheFirstNameLate(playback),
          readTitle: () => Effect.succeed(null),
        });
        const sessionId = yield* startSession(client);
        yield* sendText(client, sessionId, first);
        yield* untilEnded(client, sessionId, 1);
        yield* client.RenameSession({ sessionId, title: "Lighthouse notes" });
        yield* client.DescribeHost();
        yield* TestClock.adjust("11 seconds");
        yield* client.RenameSession({ sessionId, title: "Another name" });
        yield* playback.namesUpTo(2);

        yield* sendText(client, sessionId, rename);
        yield* untilEnded(client, sessionId, 2);

        assert.strictEqual(yield* listedTitle(client, sessionId), "Lighthouse notes");
      }),
  );

  it.effect(
    "reads the conversation's title afterwards where Claude Code ran the command and announced none",
    () =>
      Effect.gen(function* () {
        const { titles } = yield* played("slash-rename", {
          edit: (lines, query) =>
            query === 1 ? lines.filter((entry) => !isTitleAnnounced(entry)) : lines,
        });

        assert.deepStrictEqual(titles.slice(0, 2), [
          "Reply with the single word ok.",
          "Lighthouse notes",
        ]);
      }),
  );
});

/** The query's lines with each result marked as an error, as Claude Code marks a failed command. */
const resultsAsErrors = (lines: ReadonlyArray<Played>) =>
  lines.map((entry): Played =>
    "out" in entry && entry.out.type === "result"
      ? { ...entry, out: { ...entry.out, is_error: true } }
      : entry,
  );

/** The query's lines with each compaction Claude Code reports made by itself, not by a command. */
const compactedByItself = (lines: ReadonlyArray<Played>) =>
  lines.map((entry): Played =>
    "out" in entry && entry.out.type === "system" && entry.out.subtype === "compact_boundary"
      ? {
          ...entry,
          out: {
            ...entry.out,
            compact_metadata: { ...entry.out.compact_metadata, trigger: "auto" as const },
          },
        }
      : entry,
  );

describe("the read of the conversation's title for /rename", () => {
  it.effect("is not made where Claude Code's result marks the command as failed", () =>
    Effect.gen(function* () {
      const { titles } = yield* played("slash-rename", {
        edit: (lines, query) =>
          query === 1 ? resultsAsErrors(lines.filter((entry) => !isTitleAnnounced(entry))) : lines,
      });

      assert.deepStrictEqual(titles.slice(0, 2), [
        "Reply with the single word ok.",
        "Reply with the single word ok.",
      ]);
    }),
  );

  it.effect(
    "is given up when the user stops the Turn while it waits, which then ends at once, and names nothing",
    () =>
      Effect.gen(function* () {
        const reading = yield* Deferred.make<void>();
        const sdk = replayRecording("slash-rename", {
          edit: (lines, query) =>
            query === 1 ? lines.filter((entry) => !isTitleAnnounced(entry)) : lines,
        });
        const client = yield* connectedOn({
          ...sdk,
          readTitle: () => Effect.andThen(Deferred.succeed(reading, undefined), Effect.never),
        });
        const sessionId = yield* startSession(client);
        const [first = "", rename = ""] = recordedMessages("slash-rename");
        yield* client.SendMessage({
          sessionId,
          itemId: SessionItemId.make(randomUUID()),
          text: first,
        });
        yield* untilEnded(client, sessionId, 1);
        yield* client.SendMessage({
          sessionId,
          itemId: SessionItemId.make(randomUUID()),
          text: rename,
        });
        for (let step = 0; !(yield* Deferred.isDone(reading)); step += 1) {
          assert.isBelow(step, 600, "The title was never read.");
          yield* TestClock.adjust("100 millis");
        }

        yield* client.StopTurn({ sessionId });
        let whole = yield* wholeOf(client, sessionId);
        for (
          let step = 0;
          whole.turns[1]?.end === null || whole.turns[1]?.end === undefined;
          step += 1
        ) {
          assert.isBelow(step, 10, "The Turn did not end within a second of the stop.");
          yield* TestClock.adjust("100 millis");
          whole = yield* wholeOf(client, sessionId);
        }

        assert.strictEqual(whole.turns[1]?.end?.reason, "completed");
        assert.strictEqual(yield* listedTitle(client, sessionId), "Reply with the single word ok.");
      }),
  );
});

describe("what a command prints", () => {
  it.effect(
    "is the Turn's answer in Claude Code's words, and the stand-in Model name it comes under is no Model of the Turn",
    () =>
      Effect.gen(function* () {
        const { whole } = yield* played("slash-context");
        const noFigures = yield* played("slash-rename", {
          edit: (lines, query) => (query === 2 ? withoutFiguresSinceTheLastResult(lines) : lines),
        });

        assert.match(answersOf(whole, 0).join(""), /^## Context Usage\n/u);
        assert.deepStrictEqual(
          [whole.turns[0]?.end?.reason, whole.turns[0]?.usage?.models],
          ["completed", []],
        );
        assert.deepStrictEqual(
          [answersOf(noFigures.whole, 2), noFigures.whole.turns[2]?.usage?.models],
          [["Session renamed to: lighthouse-notes"], []],
        );
        assert.notInclude(JSON.stringify(whole.turns), "<synthetic>");
      }),
  );

  it.effect("gives Claude Code's own words for a command it does not run here", () =>
    Effect.gen(function* () {
      const { whole } = yield* played("slash-unavailable");

      assert.deepStrictEqual(answersOf(whole, 0), ["/help isn't available in this environment."]);
      assert.deepStrictEqual(
        [whole.turns[0]?.end?.reason, whole.turns[0]?.end?.message, whole.turns[0]?.usage?.models],
        ["completed", null, []],
      );
    }),
  );
});

describe("Claude Code's /compact", () => {
  it.effect(
    "is saved as a compaction of the conversation, by the user, with the tokens before and after, and the next Turn goes on in the same conversation",
    () =>
      Effect.gen(function* () {
        const { whole } = yield* played("slash-compact");
        const compactions = whole.items.flatMap((item) =>
          item.content._tag === "Compaction"
            ? [{ turn: whole.turns.findIndex((turn) => turn.id === item.turnId), item }]
            : [],
        );

        assert.deepStrictEqual(
          compactions.map(({ item, turn }) => [turn, item.closing]),
          [[1, "completed"]],
        );
        const content = compactions[0]?.item.content;
        assert.deepStrictEqual(
          content?._tag === "Compaction"
            ? [content.by, content.tokensBefore, content.tokensAfter]
            : [],
          ["user", 24_722, 8538],
        );
        assert.deepStrictEqual(
          whole.turns.map((turn) => turn.end?.reason),
          ["completed", "completed", "completed"],
        );
        assert.deepStrictEqual(answersOf(whole, 2), ["ok"]);
        assert.strictEqual(new Set(whole.turns.map((turn) => turn.conversation.id)).size, 1);
      }),
  );

  it.effect("is saved as Claude Code's own where it compacted by itself", () =>
    Effect.gen(function* () {
      const { whole } = yield* played("slash-compact", {
        edit: (lines, query) => (query === 1 ? compactedByItself(lines) : lines),
      });
      const content = whole.items.find((item) => item.content._tag === "Compaction")?.content;

      assert.strictEqual(content?._tag === "Compaction" ? content.by : undefined, "harness");
    }),
  );
});
