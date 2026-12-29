import { NodeFileSystem } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { Effect, FileSystem, Option, Queue, Redacted, Stream } from "effect";
import { TestClock } from "effect/testing";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { connectToHost } from "./client/connection.ts";
import type { HostClient } from "./client/connection.ts";
import { nameLimit } from "./conversation-names.ts";
import type { HarnessReport, StreamInput, TurnStart } from "./harness-contract.ts";
import { databaseFileName, startHost } from "./host.ts";
import type { RunningHost } from "./host.ts";
import { AnswerText, SessionItemId } from "./shapes.ts";
import type { SessionId, WholeSession } from "./shapes.ts";

const access = Redacted.make("the-windows-access-for-this-test");

const conversation = "the-conversation";

const answered = (message: TurnStart["message"]): ReadonlyArray<HarnessReport> => [
  { _tag: "MessageTaken", id: message.id, rawId: null },
  {
    _tag: "ItemReported",
    id: SessionItemId.make(randomUUID()),
    rawId: null,
    subagent: null,
    content: new AnswerText({ text: message.text }),
    closing: "completed",
  },
  { _tag: "ResumePositionMoved", conversationId: conversation, position: randomUUID() },
  { _tag: "TurnEnded", reason: "completed", message: null, stopReason: null, usage: null },
];

/**
 * A Harness Adapter that names on its stream and answers a name only as the test says, through
 * `answers`; it notes each name handed to it and each one written into a conversation's file.
 */
const namingHarness = Effect.gen(function* () {
  const answers = yield* Queue.unbounded<HarnessReport>();
  const handed: Array<{ readonly attempt: number; readonly name: string }> = [];
  const written: Array<string> = [];
  const note = (input: StreamInput) =>
    Effect.sync(() => {
      if (input._tag === "NameConversation") {
        handed.push({ attempt: input.attempt, name: input.name });
      }
    });
  const runTurn = (start: TurnStart, inputs: Stream.Stream<StreamInput>) => ({
    reports: Stream.fromIterable(answered(start.message)).pipe(
      Stream.concat(
        Stream.merge(inputs.pipe(Stream.tap(note), Stream.drain), Stream.fromQueue(answers)),
      ),
    ),
    takesTurn: () => Effect.succeed(true),
  });
  return {
    answers,
    handed,
    written,
    module: {
      id: "naming",
      harnessAdapter: () => ({
        name: "A Harness that names on its stream",
        capabilities: [],
        installCommand: "install it",
        signInCommand: "sign it in",
        conversationRetentionSetting: "keepFor",
        permissionModes: ["askForApproval", "fullAccess"] as const,
        plan: false,
        askDeclarations: () => Effect.succeed(null),
        runTurn,
        namesOnStream: true,
        nameConversation: ({ name }: { readonly name: string }) =>
          Effect.sync(() => {
            written.push(name);
          }),
      }),
    },
  };
});

const hostWith = (module: Effect.Success<typeof namingHarness>["module"]) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const dataFolder = yield* fs.makeTempDirectoryScoped({ prefix: "dm-bench-names-test-" });
    const host = yield* startHost({ dataFolder, port: 0, access, modules: [module] });
    return { host, dataFolder };
  }).pipe(Effect.provide(NodeFileSystem.layer));

/** The names last written that the Host keeps for its Harness Conversations, read from its file. */
const namesWrittenIn = (dataFolder: string): ReadonlyArray<string | null> => {
  const db = new DatabaseSync(join(dataFolder, databaseFileName), { readOnly: true });
  try {
    return db
      .prepare("SELECT name_written FROM harness_conversations")
      .all()
      .map((row) => (typeof row["name_written"] === "string" ? row["name_written"] : null));
  } finally {
    db.close();
  }
};

const connect = (host: RunningHost) => TestClock.withLive(connectToHost({ url: host.url, access }));

const wholeOf = (client: HostClient, sessionId: SessionId) =>
  client.OpenSession({ sessionId }).pipe(
    Stream.runHead,
    Effect.map(Option.getOrThrow),
    Effect.map((update) => (update._tag === "WholeSession" ? update : assert.fail(update._tag))),
  );

const untilSeen = Effect.fnUntraced(function* (client: HostClient, done: () => boolean) {
  for (let asked = 0; !done(); asked += 1) {
    if (asked === 1000) {
      return assert.fail("What was waited for did not happen.");
    }
    yield* client.DescribeHost();
  }
});

const untilEnded = Effect.fnUntraced(function* (client: HostClient, sessionId: SessionId) {
  for (let asked = 0; asked < 1000; asked += 1) {
    const whole: WholeSession = yield* wholeOf(client, sessionId);
    if (whole.turns.length === 1 && whole.turns[0]?.end !== null) {
      return whole;
    }
  }
  return assert.fail("The Session's Turn did not end.");
});

describe("a name handed to an open stream", () => {
  it.effect(
    "is answered by the answer that names its own hand-over: a late answer to an earlier hand-over of the same name, given up at its limit, answers nothing",
    () =>
      Effect.gen(function* () {
        const harness = yield* namingHarness;
        const { dataFolder, host } = yield* hostWith(harness.module);
        const client = yield* connect(host);
        const project = yield* client.ProjectForFolder({ folder: "/Users/someone/code/app" });
        const { id: sessionId } = yield* client.StartSession({ projectId: project.id });
        yield* client.SendMessage({
          sessionId,
          itemId: SessionItemId.make(randomUUID()),
          text: "Hello.",
        });
        yield* untilEnded(client, sessionId);

        yield* client.RenameSession({ sessionId, title: "A" });
        yield* untilSeen(client, () => harness.handed.length === 1);
        yield* TestClock.adjust(nameLimit);
        yield* client.DescribeHost();
        yield* client.RenameSession({ sessionId, title: "A" });
        yield* untilSeen(client, () => harness.handed.length === 2);
        const [first, second] = harness.handed;
        yield* Queue.offer(harness.answers, {
          _tag: "NameRefused",
          attempt: first?.attempt ?? -1,
          message: "Too late.",
        });
        yield* Queue.offer(harness.answers, {
          _tag: "NameWritten",
          attempt: second?.attempt ?? -1,
          conversationId: conversation,
        });
        yield* untilSeen(client, () => namesWrittenIn(dataFolder).includes("A"));
        yield* TestClock.adjust("35 minutes");
        yield* client.DescribeHost();
        yield* TestClock.adjust("1 minute");

        assert.deepStrictEqual(
          harness.handed.map(({ name }) => name),
          ["A", "A"],
        );
        assert.notStrictEqual(first?.attempt, second?.attempt);
        // The second hand-over was answered as written, so nothing is written once the idle time
        // has ended the stream.
        assert.deepStrictEqual(harness.written, []);
      }),
  );
});
