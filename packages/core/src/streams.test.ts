/**
 * A Harness's stream that outlives its Turn, behind the Host's connection: a real Host on a
 * throwaway Data Folder, asked as a Client asks, with a stand-in Harness Adapter that holds its
 * stream open after a Turn's end, as no Harness Adapter DM Bench ships does yet.
 */
import { NodeFileSystem } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Exit, FileSystem, Option, Redacted, Scope, Stream } from "effect";
import { TestClock } from "effect/testing";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { connectToHost } from "./client/connection.ts";
import type { HostClient } from "./client/connection.ts";
import type { HarnessReport, StreamInput, TurnStart } from "./harness-contract.ts";
import { startHost } from "./host.ts";
import type { RunningHost } from "./host.ts";
import { AnswerText, SessionItemId, Todo, TodoList } from "./shapes.ts";
import type { SessionId, WholeSession } from "./shapes.ts";

const access = Redacted.make("the-windows-access-for-this-test");

// The messages on which the stand-in does other than answer and hold its stream: after the
// answer to the first it no longer holds it; after the answer to the second it ends it; the
// third it takes and works on until it is stopped, when it ends the Turn as completed, as a
// Harness whose result was on its way; and as it is handed the fourth as a next Turn, it ends
// its stream without starting it.
const lastOnTheStream = "And that is all.";
const goodbye = "Goodbye.";
const keepWorking = "Keep working.";
const crash = "Crash.";
// The message whose Turn reports a todo list, of one todo named after it, and the one whose Turn
// goes on in another Harness Conversation.
const planning = "Plan this.";
const afresh = "Start afresh.";

const taken = (message: TurnStart["message"]): HarnessReport => ({
  _tag: "MessageTaken",
  id: message.id,
  rawId: null,
});

const completed: HarnessReport = {
  _tag: "TurnEnded",
  reason: "completed",
  message: null,
  stopReason: null,
  usage: null,
};

/**
 * What the stand-in reports of a Turn: the message taken, an answer in its words, the place its
 * conversation moved to, whether it holds its stream, and the Turn's end.
 */
const answered = (message: TurnStart["message"]): ReadonlyArray<HarnessReport> => [
  taken(message),
  {
    _tag: "ItemReported",
    id: SessionItemId.make(randomUUID()),
    rawId: null,
    subagent: null,
    content: new AnswerText({ text: message.text }),
    closing: "completed",
  },
  ...(message.text === planning
    ? [
        {
          _tag: "ItemReported" as const,
          id: SessionItemId.make(randomUUID()),
          rawId: null,
          subagent: null,
          content: new TodoList({
            todos: [new Todo({ id: "0", text: message.text, status: "inProgress" })],
          }),
          closing: "completed" as const,
        },
      ]
    : []),
  {
    _tag: "ResumePositionMoved",
    conversationId: message.text === afresh ? "another-conversation" : "the-conversation",
    position: randomUUID(),
  },
  { _tag: "StreamHeld", held: message.text !== lastOnTheStream },
  completed,
];

/** The todos a Turn's start handed the Harness Adapter, as the stand-in notes them. */
const todosHanded = (todoList: TurnStart["todoList"]): string =>
  todoList.length === 0 ? "" : ` with ${todoList.map((todo) => todo.text).join(", ")}`;

/** What the stand-in does with a message: its reports, and whether it ends its stream after. */
const stepOf = (
  message: TurnStart["message"],
): { readonly reports: ReadonlyArray<HarnessReport>; readonly ends: boolean } => {
  switch (message.text) {
    case keepWorking:
      return { reports: [taken(message), { _tag: "StreamHeld", held: true }], ends: false };
    case goodbye:
      return { reports: answered(message), ends: true };
    default:
      return { reports: answered(message), ends: false };
  }
};

// A message that has the stand-in write a file of that name into the Working Folder as it takes
// the message, as a Turn that changes a file.
const writing = "Write ";

/**
 * A Harness Adapter whose stream answers each Turn's message with the same words and holds the
 * stream open after each Turn's end, apart from the messages above. It notes each stream it
 * opened, the inputs each took, each stream's end, and each name written into its conversation.
 */
const holdingHarness = () => {
  const noted: Array<string> = [];
  let folder = "";
  const worked = (message: TurnStart["message"]) => {
    if (message.text.startsWith(writing)) {
      writeFileSync(join(folder, message.text.slice(writing.length)), `${message.text}\n`);
    }
    return stepOf(message);
  };
  const afterTheStart = (input: StreamInput) => {
    noted.push(
      input._tag === "StartTurn"
        ? `StartTurn ${input.message.text} ${input.permissionMode} ${String(input.title)}${todosHanded(input.todoList)}`
        : input._tag,
    );
    switch (input._tag) {
      case "StartTurn":
        return input.message.text === crash ? { reports: [], ends: true } : worked(input.message);
      case "StopTurn":
        return { reports: [completed], ends: false };
      default:
        return { reports: [], ends: false };
    }
  };
  const runTurn = (start: TurnStart, inputs: Stream.Stream<StreamInput>) =>
    Stream.suspend(() => {
      noted.push(`opened by ${start.message.text}${todosHanded(start.todoList)}`);
      folder = start.workingFolder;
      return Stream.make(worked(start.message)).pipe(
        Stream.concat(inputs.pipe(Stream.map(afterTheStart))),
        Stream.takeUntil((step) => step.ends),
        Stream.flatMap((step) => Stream.fromIterable(step.reports)),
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
        askDeclarations: () => Effect.succeed(null),
        runTurn,
        nameConversation: ({ name }: { readonly name: string }) =>
          Effect.sync(() => {
            noted.push(`named ${name}`);
          }),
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

// The test's own `git`, which reads neither the user's nor the system's settings.
const gitIn = (folder: string, ...args: ReadonlyArray<string>) =>
  execFileSync("git", args, {
    cwd: folder,
    encoding: "utf8",
    env: {
      ...Object.fromEntries(
        Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")),
      ),
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "Someone",
      GIT_AUTHOR_EMAIL: "someone@example.com",
      GIT_COMMITTER_NAME: "Someone",
      GIT_COMMITTER_EMAIL: "someone@example.com",
    },
  });

/** A repository in a throwaway folder, with one commit that holds one file. */
const repository = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const folder = yield* fs.makeTempDirectoryScoped({ prefix: "dm-bench-streams-repository-" });
  gitIn(folder, "init", "--quiet", "--initial-branch=main");
  writeFileSync(join(folder, "README.md"), "A project.\n");
  gitIn(folder, "add", "--all");
  gitIn(folder, "commit", "--quiet", "--message", "The first commit");
  return folder;
}).pipe(Effect.provide(NodeFileSystem.layer));

/** Asks the Host for the Session until its Turn at `place` has its list of changes. */
const untilChanges = Effect.fnUntraced(function* (
  client: HostClient,
  sessionId: SessionId,
  place: number,
) {
  for (let asked = 0; asked < 1000; asked += 1) {
    const whole = yield* wholeOf(client, sessionId);
    const turn = whole.turns[place];
    if (turn?.changes !== null && turn?.changes !== undefined) {
      return turn;
    }
  }
  return assert.fail(`The Turn at ${place} got no list of changes.`);
});

const newSession = Effect.fnUntraced(function* (
  client: HostClient,
  folder = "/Users/someone/code/app",
) {
  const project = yield* client.ProjectForFolder({ folder });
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
    "the Session's todo list is handed to the next Turn, also on a held stream, and to a stream opened after it",
    () =>
      Effect.gen(function* () {
        const harness = holdingHarness();
        const client = yield* connect(yield* hostWith(harness));
        const sessionId = yield* newSession(client);

        yield* send(client, sessionId, planning);
        yield* untilEnded(client, sessionId, 1);
        yield* send(client, sessionId, lastOnTheStream);
        yield* untilEnded(client, sessionId, 2);
        yield* untilSeen(client, () => harness.noted.includes("ended"));
        yield* send(client, sessionId, "Once more.");
        yield* untilEnded(client, sessionId, 3);

        assert.deepStrictEqual(harness.noted, [
          "opened by Plan this.",
          "StartTurn And that is all. fullAccess Plan this. with Plan this.",
          "ended",
          "opened by Once more. with Plan this.",
        ]);
      }),
  );

  it.effect(
    "a Turn is handed the todo list of the Harness Conversation it runs on, none once it goes on in another",
    () =>
      Effect.gen(function* () {
        const harness = holdingHarness();
        const client = yield* connect(yield* hostWith(harness));
        const sessionId = yield* newSession(client);

        yield* send(client, sessionId, planning);
        yield* untilEnded(client, sessionId, 1);
        yield* send(client, sessionId, afresh);
        yield* untilEnded(client, sessionId, 2);
        yield* send(client, sessionId, lastOnTheStream);
        yield* untilEnded(client, sessionId, 3);

        assert.deepStrictEqual(harness.noted.slice(0, 3), [
          "opened by Plan this.",
          "StartTurn Start afresh. fullAccess Plan this. with Plan this.",
          "StartTurn And that is all. fullAccess Plan this.",
        ]);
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

  it.effect(
    "a held stream that its Harness Adapter ends takes no next Turn: the next message opens a stream of its own",
    () =>
      Effect.gen(function* () {
        const harness = holdingHarness();
        const client = yield* connect(yield* hostWith(harness));
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, goodbye);
        yield* untilEnded(client, sessionId, 1);
        // A name is written only once the Session has no open stream.
        yield* client.RenameSession({ sessionId, title: "Farewell" });
        yield* untilSeen(client, () => harness.noted.includes("named Farewell"));

        yield* send(client, sessionId, "Hello again.");
        const whole = yield* untilEnded(client, sessionId, 2);

        assert.deepStrictEqual(harness.noted, [
          `opened by ${goodbye}`,
          "ended",
          "named Farewell",
          "opened by Hello again.",
        ]);
        assert.deepStrictEqual(
          whole.turns.map((turn) => turn.end?.reason),
          ["completed", "completed"],
        );
      }),
  );

  it.effect(
    "a next Turn handed to a held stream that its Harness Adapter then ends without starting it ends as failed, and the next message opens a stream of its own",
    () =>
      Effect.gen(function* () {
        const harness = holdingHarness();
        const client = yield* connect(yield* hostWith(harness));
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, "Hello.");
        yield* untilEnded(client, sessionId, 1);

        yield* send(client, sessionId, crash);
        const afterTheCrash = yield* untilEnded(client, sessionId, 2);
        yield* send(client, sessionId, "Hello again.");
        yield* untilEnded(client, sessionId, 3);

        assert.deepStrictEqual(
          afterTheCrash.turns.map((turn) => turn.end?.reason),
          ["completed", "failed"],
        );
        assert.deepStrictEqual(harness.noted, [
          "opened by Hello.",
          `StartTurn ${crash} fullAccess Hello.`,
          "ended",
          "opened by Hello again.",
        ]);
      }),
  );

  it.effect(
    "the Host's stop ends a held stream whose Turn ends as completed at the stop, without waiting for its limit",
    () =>
      Effect.gen(function* () {
        const harness = holdingHarness();
        const dataFolder = yield* Effect.provide(
          Effect.flatMap(FileSystem.FileSystem, (fs) =>
            fs.makeTempDirectoryScoped({ prefix: "dm-bench-streams-test-" }),
          ),
          NodeFileSystem.layer,
        );
        const run = yield* Scope.make();
        const client = yield* connect(
          yield* startHost({ dataFolder, port: 0, access, modules: [harness.module] }).pipe(
            Scope.provide(run),
          ),
        );
        const sessionId = yield* newSession(client);
        yield* send(client, sessionId, keepWorking);
        yield* untilSeen(client, () => harness.noted.length > 0);
        yield* wholeOf(client, sessionId);

        yield* Scope.close(run, Exit.void);
        const whole = yield* Effect.scoped(
          Effect.flatMap(
            connect(yield* startHost({ dataFolder, port: 0, access, modules: [harness.module] })),
            (again) => wholeOf(again, sessionId),
          ),
        );

        assert.deepStrictEqual(harness.noted, [`opened by ${keepWorking}`, "StopTurn", "ended"]);
        assert.strictEqual(whole.turns[0]?.end?.reason, "completed");
      }),
  );

  it.effect(
    "each Turn on a held stream gets its two Snapshots and its own list of changes: the next Turn's first Snapshot is captured after the second of the Turn before and before its message reaches the Harness",
    () =>
      Effect.gen(function* () {
        const harness = holdingHarness();
        const folder = yield* repository;
        const client = yield* connect(yield* hostWith(harness));
        const sessionId = yield* newSession(client, folder);
        yield* send(client, sessionId, `${writing}a.txt`);
        yield* untilEnded(client, sessionId, 1);
        yield* untilChanges(client, sessionId, 0);

        yield* send(client, sessionId, `${writing}b.txt`);
        yield* untilEnded(client, sessionId, 2);
        const second = yield* untilChanges(client, sessionId, 1);
        const first = (yield* wholeOf(client, sessionId)).turns[0];

        assert.deepStrictEqual(harness.noted, [
          `opened by ${writing}a.txt`,
          `StartTurn ${writing}b.txt fullAccess ${writing}a.txt`,
        ]);
        for (const turn of [first, second]) {
          assert.strictEqual(turn?.snapshots?.before._tag, "SnapshotTaken");
          assert.strictEqual(turn?.snapshots?.after?._tag, "SnapshotTaken");
        }
        assert.deepStrictEqual(
          [first, second].map((turn) =>
            turn?.changes?.files.map((file) => [file.path, file.change]),
          ),
          [[["a.txt", "new"]], [["b.txt", "new"]]],
        );
      }),
  );
});
