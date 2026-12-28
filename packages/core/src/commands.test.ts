/**
 * The commands DM Bench holds back and the name a Harness gives its conversation for the user's
 * rename command, behind the Host's connection: a real Host on a throwaway Data Folder, asked as
 * a Client asks, with a stand-in Harness Adapter that declares Slash Commands, names its
 * conversation as a rename command asks and makes titles when told to. Time passes on the test
 * clock only, apart from the connection's own pings and time limits.
 */
import { NodeFileSystem } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { Deferred, Effect, FileSystem, Option, Redacted, Stream } from "effect";
import { TestClock } from "effect/testing";
import { randomUUID } from "node:crypto";

import { connectToHost } from "./client/connection.ts";
import type { HostClient } from "./client/connection.ts";
import type { HarnessAnswer, HarnessReport, TurnStart } from "./harness-contract.ts";
import { startHost } from "./host.ts";
import type { RunningHost } from "./host.ts";
import { AnswerText, SessionItemId, SlashCommand } from "./shapes.ts";
import type { SessionId, WholeSession } from "./shapes.ts";

const access = Redacted.make("the-windows-access-for-this-test");

const command = (name: string, origin: SlashCommand["origin"], otherNames: Array<string> = []) =>
  new SlashCommand({
    name,
    description: `The ${name} command`,
    argumentHint: "",
    otherNames,
    origin,
  });

// The Harness's own commands, among them the one that `/new` and `/reset` run, as Claude Code
// lists them.
const harnessCommands = [
  command("clear", "harness", ["reset", "new"]),
  command("compact", "harness"),
  command("rename", "harness", ["name"]),
];

const answerWith = (slashCommands: ReadonlyArray<SlashCommand>): HarnessAnswer => ({
  declare: () => ({ options: [], unsupportedModes: [] }),
  slashCommands,
});

const renameCommand = /^\/(?:rename|name)\s+(.*)$/su;

/**
 * What the stand-in reports of a Turn: the message taken; for a rename command, the name it gave
 * its conversation, the command's words; else an answer in the message's words; then the place
 * its conversation moved to and the Turn's end.
 */
const reportsOf = (message: TurnStart["message"]): ReadonlyArray<HarnessReport> => {
  const named = renameCommand.exec(message.text)?.[1];
  return [
    { _tag: "MessageTaken", id: message.id, rawId: null },
    named === undefined
      ? {
          _tag: "ItemReported",
          id: SessionItemId.make(randomUUID()),
          rawId: null,
          subagent: null,
          content: new AnswerText({ text: message.text }),
          closing: "completed",
        }
      : { _tag: "ConversationNamed", name: named },
    { _tag: "ResumePositionMoved", conversationId: "the-conversation", position: randomUUID() },
    { _tag: "TurnEnded", reason: "completed", message: null, stopReason: null, usage: null },
  ];
};

/**
 * A Harness Adapter that declares `slashCommands`, answers each Turn as `reportsOf` says, and
 * makes the title `Made title` once `titleMade` is done. It notes each message a Turn started
 * with and each name written into its conversation.
 */
const namingHarness = (
  slashCommands: ReadonlyArray<SlashCommand>,
  titleMade: Deferred.Deferred<void>,
) => {
  const noted: Array<string> = [];
  return {
    noted,
    module: {
      id: "naming",
      harnessAdapter: {
        name: "A Harness that names its conversations",
        capabilities: [],
        installCommand: "install it",
        signInCommand: "sign it in",
        conversationRetentionSetting: "keepFor",
        permissionModes: ["askForApproval", "fullAccess"] as const,
        plan: false,
        askDeclarations: () => Effect.succeed(answerWith(slashCommands)),
        runTurn: (start: TurnStart) =>
          Stream.suspend(() => {
            noted.push(`started with ${start.message.text}`);
            return Stream.fromIterable(reportsOf(start.message));
          }),
        makeTitle: () => Effect.as(Deferred.await(titleMade), "Made title"),
        nameConversation: ({ name }: { readonly name: string }) =>
          Effect.sync(() => {
            noted.push(`named ${name}`);
          }),
      },
    },
  };
};

const connected = (harness: ReturnType<typeof namingHarness>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const dataFolder = yield* fs.makeTempDirectoryScoped({ prefix: "dm-bench-commands-test-" });
    const host: RunningHost = yield* startHost({
      dataFolder,
      port: 0,
      access,
      modules: [harness.module],
    });
    return yield* TestClock.withLive(connectToHost({ url: host.url, access }));
  }).pipe(Effect.provide(NodeFileSystem.layer));

const startSession = Effect.fnUntraced(function* (client: HostClient) {
  const project = yield* client.ProjectForFolder({ folder: "/Users/someone/code/app" });
  const { id } = yield* client.StartSession({ projectId: project.id });
  return id;
});

const send = (client: HostClient, sessionId: SessionId, text: string) =>
  client.SendMessage({ sessionId, itemId: SessionItemId.make(randomUUID()), text });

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

// The Session's title, as the complete list tells it to a new subscriber.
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

/** Opens the Session's settings until they tell the Slash Commands the Harness declared. */
const untilDeclared = Effect.fnUntraced(function* (client: HostClient, sessionId: SessionId) {
  for (let asked = 0; asked < 1000; asked += 1) {
    const settings = yield* client
      .OpenSessionSettings({ sessionId })
      .pipe(Stream.runHead, Effect.map(Option.getOrThrow));
    if (settings.declared.slashCommands.length > 0) {
      return settings.declared.slashCommands;
    }
  }
  return assert.fail("The Harness's Slash Commands were not declared.");
});

/** Why the Host refused the message, or null when it took it. */
const refusalOf = (client: HostClient, sessionId: SessionId, text: string) =>
  send(client, sessionId, text).pipe(
    Effect.as(null),
    Effect.catchTag("SendRefused", (refused) => Effect.succeed(refused.reason)),
  );

describe("the name a Harness gives its conversation for the user's rename command", () => {
  it.effect(
    "becomes the Session's title as the user's: the list shows it, a title made after it is dropped, and no name is written back into the Harness Conversation",
    () =>
      Effect.gen(function* () {
        const titleMade = yield* Deferred.make<void>();
        const harness = namingHarness(harnessCommands, titleMade);
        const client = yield* connected(harness);
        const sessionId = yield* startSession(client);

        yield* send(client, sessionId, "Explain how a lighthouse lens works.");
        yield* untilEnded(client, sessionId, 1);
        yield* send(client, sessionId, "/rename   Lighthouse   notes ");
        yield* untilEnded(client, sessionId, 2);
        yield* Deferred.succeed(titleMade, undefined);
        yield* TestClock.adjust("1 minute");
        yield* send(client, sessionId, "Go on.");
        yield* untilEnded(client, sessionId, 3);
        yield* TestClock.adjust("1 minute");

        assert.strictEqual(yield* listedTitle(client, sessionId), "Lighthouse notes");
        assert.deepStrictEqual(harness.noted, [
          "started with Explain how a lighthouse lens works.",
          "started with /rename   Lighthouse   notes ",
          "started with Go on.",
        ]);
      }),
  );

  it.effect(
    "is the user's title, which a title made afterwards for the first message leaves, also where the two are the same words",
    () =>
      Effect.gen(function* () {
        const titleMade = yield* Deferred.make<void>();
        const client = yield* connected(namingHarness(harnessCommands, titleMade));
        const sessionId = yield* startSession(client);

        yield* send(client, sessionId, "Lighthouse notes");
        yield* untilEnded(client, sessionId, 1);
        yield* send(client, sessionId, "/rename Lighthouse notes");
        yield* untilEnded(client, sessionId, 2);
        yield* Deferred.succeed(titleMade, undefined);
        yield* TestClock.adjust("1 minute");

        assert.strictEqual(yield* listedTitle(client, sessionId), "Lighthouse notes");
      }),
  );

  it.effect("names nothing when it is empty once its whitespace is collapsed", () =>
    Effect.gen(function* () {
      const titleMade = yield* Deferred.make<void>();
      const client = yield* connected(namingHarness(harnessCommands, titleMade));
      const sessionId = yield* startSession(client);

      yield* send(client, sessionId, "/rename  ");
      yield* untilEnded(client, sessionId, 1);

      assert.strictEqual(yield* listedTitle(client, sessionId), "/rename");
    }),
  );
});

describe("the commands DM Bench holds back", () => {
  it.effect(
    "refuses /clear, also with words after it, and /new and /reset, and saves nothing of them",
    () =>
      Effect.gen(function* () {
        const titleMade = yield* Deferred.make<void>();
        const harness = namingHarness(harnessCommands, titleMade);
        const client = yield* connected(harness);
        const sessionId = yield* startSession(client);
        yield* untilDeclared(client, sessionId);

        const refusals = [];
        for (const text of ["/clear", "/clear and start over", "  /CLEAR", "/new", "/reset x"]) {
          refusals.push(yield* refusalOf(client, sessionId, text));
        }
        const whole = yield* wholeOf(client, sessionId);

        assert.deepStrictEqual(refusals, [
          "commandHeldBack",
          "commandHeldBack",
          "commandHeldBack",
          "commandHeldBack",
          "commandHeldBack",
        ]);
        assert.deepStrictEqual([whole.items, whole.turns, harness.noted], [[], [], []]);
        assert.isNull(yield* listedTitle(client, sessionId));
      }),
  );

  it.effect(
    "sends /new and /reset where the Harness declares a command or skill of the user's own under that name, and still holds /clear back",
    () =>
      Effect.gen(function* () {
        const titleMade = yield* Deferred.make<void>();
        const harness = namingHarness(
          [...harnessCommands, command("new", "user"), command("reset", "user")],
          titleMade,
        );
        const client = yield* connected(harness);
        const sessionId = yield* startSession(client);
        yield* untilDeclared(client, sessionId);

        const refusals = [];
        for (const text of ["/new", "/reset", "/clear"]) {
          refusals.push(yield* refusalOf(client, sessionId, text));
          yield* untilEnded(
            client,
            sessionId,
            refusals.filter((refusal) => refusal === null).length,
          );
        }

        assert.deepStrictEqual(refusals, [null, null, "commandHeldBack"]);
        assert.deepStrictEqual(harness.noted, ["started with /new", "started with /reset"]);
      }),
  );
});
