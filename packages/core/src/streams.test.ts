/**
 * A Harness's stream that outlives its Turn, behind the Host's connection: a real Host on a
 * throwaway Data Folder, asked as a Client asks, with a stand-in Harness Adapter that holds its
 * stream open after a Turn's end, as no Harness Adapter DM Bench ships does yet.
 */
import { NodeFileSystem } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Exit, FileSystem, Option, Redacted, Scope, Stream } from "effect";
import { TestClock } from "effect/testing";
import { randomUUID } from "node:crypto";

import { connectToHost } from "./client/connection.ts";
import type { HostClient } from "./client/connection.ts";
import type { HarnessReport, StreamInput, TurnStart } from "./harness-contract.ts";
import { startHost } from "./host.ts";
import type { RunningHost } from "./host.ts";
import { AnswerText, SessionItemId } from "./shapes.ts";
import type { SessionId, WholeSession } from "./shapes.ts";

const access = Redacted.make("the-windows-access-for-this-test");

// The message after whose answer the stand-in no longer holds its stream.
const lastOnTheStream = "And that is all.";

/** What the stand-in reports of a Turn: the message taken, an answer in its words, and its end. */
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
  ...(message.text === lastOnTheStream
    ? [{ _tag: "StreamHeld" as const, held: false }]
    : [{ _tag: "StreamHeld" as const, held: true }]),
  { _tag: "TurnEnded", reason: "completed", message: null, stopReason: null, usage: null },
];

/**
 * A Harness Adapter whose stream answers each Turn's message with the same words and holds the
 * stream open after each Turn's end, until it answered `lastOnTheStream`. It notes each stream
 * it opened, the inputs each took, and each stream's end.
 */
const holdingHarness = () => {
  const noted: Array<string> = [];
  const afterTheStart = (input: StreamInput): ReadonlyArray<HarnessReport> => {
    noted.push(
      input._tag === "StartTurn"
        ? `StartTurn ${input.message.text} ${input.permissionMode} ${String(input.title)}`
        : input._tag,
    );
    return input._tag === "StartTurn" ? answered(input.message) : [];
  };
  const runTurn = (start: TurnStart, inputs: Stream.Stream<StreamInput>) =>
    Stream.suspend(() => {
      noted.push(`opened by ${start.message.text}`);
      return Stream.fromIterable(answered(start.message)).pipe(
        Stream.concat(
          inputs.pipe(Stream.flatMap((input) => Stream.fromIterable(afterTheStart(input)))),
        ),
        Stream.ensuring(Effect.sync(() => noted.push("ended"))),
      );
    });
  return {
    noted,
    module: {
      id: "holding",
      harnessAdapter: {
        name: "A Harness that holds its stream",
        capabilities: [],
        installCommand: "install it",
        signInCommand: "sign it in",
        conversationRetentionSetting: "keepFor",
        permissionModes: ["askForApproval", "fullAccess"] as const,
        plan: false,
        askOptions: Effect.succeed(null),
        runTurn,
      },
    },
  };
};

const hostWith = (harness: ReturnType<typeof holdingHarness>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const dataFolder = yield* fs.makeTempDirectoryScoped({ prefix: "dm-bench-streams-test-" });
    return yield* startHost({ dataFolder, port: 0, access, modules: [harness.module] });
  }).pipe(Effect.provide(NodeFileSystem.layer));

const connect = (host: RunningHost) => TestClock.withLive(connectToHost({ url: host.url, access }));

const wholeOf = (client: HostClient, sessionId: SessionId) =>
  client.OpenSession({ sessionId }).pipe(
    Stream.runHead,
    Effect.map(Option.getOrThrow),
    Effect.map((update) => (update._tag === "WholeSession" ? update : assert.fail(update._tag))),
  );

/** Asks the Host for the Session until it holds that many Turns and all of them have ended. */
const untilEnded = Effect.fnUntraced(function* (
  client: HostClient,
  sessionId: SessionId,
  turns: number,
) {
  for (let asked = 0; asked < 1000; asked += 1) {
    const whole: WholeSession = yield* wholeOf(client, sessionId);
    if (whole.turns.length === turns && whole.turns.every((turn) => turn.end !== null)) {
      return whole;
    }
  }
  return assert.fail(`The Session did not hold ${turns} ended Turns.`);
});

/** Makes round trips to the Host until `done` holds. */
const untilSeen = Effect.fnUntraced(function* (client: HostClient, done: () => boolean) {
  for (let asked = 0; !done(); asked += 1) {
    if (asked === 1000) {
      return assert.fail("What was waited for did not happen.");
    }
    yield* client.DescribeHost();
  }
});

const newSession = Effect.fnUntraced(function* (client: HostClient) {
  const project = yield* client.ProjectForFolder({ folder: "/Users/someone/code/app" });
  const { id } = yield* client.StartSession({ projectId: project.id });
  return id;
});

const send = (client: HostClient, sessionId: SessionId, text: string) =>
  client.SendMessage({ sessionId, itemId: SessionItemId.make(randomUUID()), text });

describe("a Harness's stream that outlives its Turn", () => {
  it.effect(
    "a message sent while no Turn runs on a held stream starts the next Turn on that stream, in the same Harness Conversation and with what the Session is set to then; the stream ends once it is no longer held, and the next message opens another",
    () =>
      Effect.gen(function* () {
        const harness = holdingHarness();
        const client = yield* connect(yield* hostWith(harness));
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, "Hello.");
        yield* untilEnded(client, sessionId, 1);
        yield* client.ChangeSessionSettings({ sessionId, permissionMode: "askForApproval" });
        const heldAfterTheFirst = [...harness.noted];

        yield* send(client, sessionId, lastOnTheStream);
        const whole = yield* untilEnded(client, sessionId, 2);
        yield* untilSeen(client, () => harness.noted.includes("ended"));
        const endedAfterTheLast = [...harness.noted];
        yield* send(client, sessionId, "Once more.");
        yield* untilEnded(client, sessionId, 3);

        assert.deepStrictEqual(heldAfterTheFirst, ["opened by Hello."]);
        assert.deepStrictEqual(endedAfterTheLast, [
          "opened by Hello.",
          "StartTurn And that is all. askForApproval Hello.",
          "ended",
        ]);
        assert.deepStrictEqual(
          whole.turns.map((turn) => turn.end?.reason),
          ["completed", "completed"],
        );
        const [first, second] = whole.turns;
        assert.deepStrictEqual(second?.conversation, first?.conversation);
        assert.deepStrictEqual(
          whole.items.map((item) => [
            item.turnId === second?.id ? "second" : "first",
            item.content._tag,
            item.closing,
          ]),
          [
            ["first", "UserMessage", "completed"],
            ["first", "AnswerText", "completed"],
            ["second", "UserMessage", "completed"],
            ["second", "AnswerText", "completed"],
          ],
        );
        assert.deepStrictEqual(harness.noted.slice(3), ["opened by Once more."]);
      }),
  );

  it.effect(
    "a stop while no Turn runs on a held stream hands the stream nothing, and a delete of the Session ends the stream",
    () =>
      Effect.gen(function* () {
        const harness = holdingHarness();
        const client = yield* connect(yield* hostWith(harness));
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, "Hello.");
        yield* untilEnded(client, sessionId, 1);

        yield* client.StopTurn({ sessionId });
        const afterTheStop = [...harness.noted];
        yield* client.DeleteSession({ sessionId });

        assert.deepStrictEqual(afterTheStop, ["opened by Hello."]);
        assert.deepStrictEqual(harness.noted, ["opened by Hello.", "ended"]);
      }),
  );

  it.effect("the Host's stop ends a held stream on which no Turn runs", () =>
    Effect.gen(function* () {
      const harness = holdingHarness();
      const run = yield* Scope.make();
      const client = yield* connect(yield* hostWith(harness).pipe(Scope.provide(run)));
      const sessionId = yield* newSession(client);
      yield* send(client, sessionId, "Hello.");
      yield* untilEnded(client, sessionId, 1);

      yield* Scope.close(run, Exit.void);

      assert.deepStrictEqual(harness.noted, ["opened by Hello.", "ended"]);
    }),
  );
});
