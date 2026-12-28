/**
 * The Slash Commands Claude Code takes in a Working Folder, behind the Host's connection: a real
 * Host on a throwaway Data Folder with the Claude Code Harness Adapter and a recording of the
 * real Claude Code in a scratch folder with a command of its own, played where the Agent SDK
 * would deliver its messages. What the Harness declares is asked per folder, without a message,
 * replaced by a Turn's start and by Claude Code's message that its commands changed, and cut to
 * its limits where it enters. Time passes on the test clock only, apart from the connection's
 * own pings and time limits.
 */
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { connectToHost } from "@dm-bench/core/client";
import type { HostClient } from "@dm-bench/core/client";
import { startHost } from "@dm-bench/core/host";
import type { RunningHost } from "@dm-bench/core/host";
import { SessionItemId, SlashCommand, slashCommandLimits } from "@dm-bench/core/shapes";
import type {
  SessionId,
  SessionItem,
  SessionUpdate,
  SettingsOfSession,
} from "@dm-bench/core/shapes";
import { NodeFileSystem } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { Effect, FileSystem, Option, Queue, Redacted, Stream } from "effect";
import { TestClock } from "effect/testing";
import { randomUUID } from "node:crypto";

import type { AgentQuery, ClaudeCodeCommand, StartUpAnswer } from "./agent-sdk.ts";
import { claudeCodeAdapter } from "./host.ts";
import type { AgentSdk } from "./host.ts";
import { readRecording, recordedMessages, replayRecording } from "./recordings.ts";
import type { PlaybackOptions } from "./replay/playback.ts";

const access = Redacted.make("the-windows-access-for-this-test");
const recording = "slash-commands";
const [ownCommandSent = ""] = recordedMessages(recording);
const folder = "/Users/someone/code/app";
const otherFolder = "/Users/someone/code/site";
const foldersOwn = "scratch-greeting";

const throwawayDataFolder = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.makeTempDirectoryScoped({ prefix: "dm-bench-slash-commands-test-" });
}).pipe(Effect.provide(NodeFileSystem.layer));

const hostOn = (dataFolder: string, sdk: AgentSdk) =>
  startHost({ dataFolder, port: 0, access, modules: [claudeCodeAdapter({ sdk })] });

// The connection's pings and time limits run on real time, as they do in the Window.
const connect = (host: RunningHost) => TestClock.withLive(connectToHost({ url: host.url, access }));

const connectedOn = (sdk: AgentSdk) =>
  Effect.flatMap(throwawayDataFolder, (dataFolder) =>
    Effect.flatMap(hostOn(dataFolder, sdk), connect),
  );

// Claude Code's start-up answers in the recording: the one it gave without a message, then
// its query's own.
const [askedAnswer, turnsAnswer] = readRecording(recording).flatMap((entry) =>
  "startUp" in entry ? [entry.startUp] : [],
);

const present = <A>(value: A | undefined): A =>
  value === undefined ? assert.fail("What the test reads is not there.") : value;

const commandsOf = (answer: StartUpAnswer | undefined) => present(answer?.commands);

const long = (letter: string, length: number) => letter.repeat(length);

const cutAt = (words: string, characters: number) =>
  Array.from(words).slice(0, characters).join("");

// A Slash Command as a Client is told it, from a command Claude Code listed: some of Claude
// Code's own descriptions and hints are longer than they are let in.
const declaredOf = (command: ClaudeCodeCommand) =>
  new SlashCommand({
    name: command.name,
    description: cutAt(command.description ?? "", slashCommandLimits.description),
    argumentHint: cutAt(command.argumentHint ?? "", slashCommandLimits.argumentHint),
    otherNames: command.aliases ?? [],
    origin: command.builtin === true ? "harness" : "user",
  });

const namesOf = (settings: SettingsOfSession) =>
  settings.declared.slashCommands.map(({ name }) => name);

const startSession = (client: HostClient, inFolder = folder) =>
  Effect.gen(function* () {
    const project = yield* client.ProjectForFolder({ folder: inFolder });
    const { id } = yield* client.StartSession({ projectId: project.id });
    return id;
  });

/**
 * A Client that follows the Session's settings: what it was told last once the clock moved in
 * steps of 100 ms, with a request to the Host after each, until what it was told holds, for at
 * most a minute, or for a whole minute.
 */
const followSettings = Effect.fnUntraced(function* (client: HostClient, sessionId: SessionId) {
  const told = yield* Queue.unbounded<SettingsOfSession>();
  const all: Array<SettingsOfSession> = [];
  yield* client.OpenSessionSettings({ sessionId }).pipe(
    Stream.runForEach((settings) =>
      Effect.andThen(
        Effect.sync(() => all.push(settings)),
        Queue.offer(told, settings),
      ),
    ),
    Effect.forkScoped,
  );
  let last = yield* Queue.take(told);
  const latest = Effect.map(Queue.clear(told), (newer) => {
    last = newer.at(-1) ?? last;
    return last;
  });
  const step = Effect.andThen(TestClock.adjust("100 millis"), client.DescribeHost());
  const until = Effect.fnUntraced(function* (holds: (settings: SettingsOfSession) => boolean) {
    for (let steps = 0; ; steps += 1) {
      const now = yield* latest;
      if (holds(now)) {
        return now;
      }
      if (steps >= 600) {
        return yield* Effect.die(new Error("The settings did not come to the state awaited."));
      }
      yield* step;
    }
  });
  const afterAMinute = Effect.andThen(Effect.repeat(step, { times: 599 }), latest);
  return { first: last, until, afterAMinute, all };
});

const declaresCommands = (settings: SettingsOfSession) =>
  settings.declared.slashCommands.length > 0;

const send = (client: HostClient, sessionId: SessionId, text: string) =>
  client.SendMessage({ sessionId, itemId: SessionItemId.make(randomUUID()), text });

const numberOf = (update: SessionUpdate): number =>
  update._tag === "WholeSession" ? update.session.newestChange : update.number;

/** What the Session holds once `turns` of its Turns have ended, the clock moved in steps of 100 ms. */
const playUntilTheTurnEnded = Effect.fnUntraced(function* (
  client: HostClient,
  sessionId: SessionId,
  turns = 1,
) {
  const queue = yield* Queue.unbounded<SessionUpdate>();
  yield* client.OpenSession({ sessionId }).pipe(
    Stream.runForEach((update) => Queue.offer(queue, update)),
    Effect.forkScoped,
  );
  const received: Array<SessionUpdate> = [];
  const ended = () =>
    new Set(
      received.flatMap((update) =>
        update.turns.flatMap((turn) => (turn.end === null ? [] : [turn.id])),
      ),
    ).size >= turns;
  for (let step = 0; !ended(); step += 1) {
    if (step > 600) {
      return yield* Effect.die(new Error("The Turn did not end."));
    }
    yield* TestClock.adjust("100 millis");
    yield* client.DescribeHost();
    received.push(...(yield* Queue.clear(queue)));
  }
  const items = new Map<string, SessionItem>();
  for (const update of received.toSorted((a, b) => numberOf(a) - numberOf(b))) {
    for (const item of update.items) {
      items.set(item.id, item);
    }
  }
  return [...items.values()];
}, Effect.scoped);

/**
 * The Agent SDK of the recording, which counts the start-up answers asked of it without a
 * message, by the folder each was asked in, and gives `answerIn` its answer for a folder where
 * it names one.
 */
const askedPerFolder = (
  options: PlaybackOptions & {
    readonly answerIn?: (workingFolder: string) => StartUpAnswer | undefined;
  } = {},
) => {
  const sdk = replayRecording(recording, options);
  const asked: Array<string> = [];
  const counting: AgentSdk = {
    query: sdk.query,
    queryOnce: sdk.queryOnce,
    renameSession: sdk.renameSession,
    readTitle: sdk.readTitle,
    startUp: (workingFolder) =>
      Effect.suspend(() => {
        asked.push(workingFolder);
        const answer = options.answerIn?.(workingFolder);
        return answer === undefined ? sdk.startUp(workingFolder) : Effect.succeed(answer);
      }),
  };
  return { sdk: counting, asked };
};

// A command of the folder's own, and a query whose start-up answer lists only it.
const ownOf = (name: string): ClaudeCodeCommand => ({
  name,
  description: "A command of the folder's own (project)",
  argumentHint: "",
});

const listing = (running: AgentQuery, own: ClaudeCodeCommand): AgentQuery => ({
  ...running,
  startUpAnswer: Effect.map(
    running.startUpAnswer,
    Option.map((answer) => ({ ...answer, commands: [own] })),
  ),
});

describe("the Slash Commands of a Working Folder with the Claude Code Harness Adapter", () => {
  it.effect(
    "are asked without a message once a Client opens the settings of a Session in the folder, and reach it with what the Harness declares: Claude Code's own as the Harness's and the folder's own as the user's, each with its description, the hint for its arguments and its other names, in Claude Code's order",
    () =>
      Effect.gen(function* () {
        const playback = askedPerFolder();
        const client = yield* connectedOn(playback.sdk);
        const sessionId = yield* startSession(client);
        const askedBeforeOpening = playback.asked.length;

        const settings = yield* followSettings(client, sessionId);
        const declared = yield* settings.until(declaresCommands);

        assert.strictEqual(askedBeforeOpening, 0);
        assert.deepStrictEqual(settings.first.declared.slashCommands, []);
        assert.deepStrictEqual(playback.asked, [folder]);
        assert.deepStrictEqual(
          declared.declared.slashCommands,
          commandsOf(askedAnswer).map(declaredOf),
        );
        assert.deepStrictEqual(
          declared.declared.slashCommands.find(({ name }) => name === foldersOwn),
          new SlashCommand({
            name: foldersOwn,
            description: "Greets someone by name, in one word and the name (project)",
            argumentHint: "<name>",
            otherNames: [],
            origin: "user",
          }),
        );
        assert.deepStrictEqual(
          declared.declared.slashCommands.find(({ name }) => name === "clear"),
          new SlashCommand({
            name: "clear",
            description:
              "Start a new session with empty context; loops carry over, and the old one stays in /resume",
            argumentHint: "[name]",
            otherNames: ["reset", "new"],
            origin: "harness",
          }),
        );
      }),
  );

  it.effect(
    "are asked once in the Host's run for each folder: a further Session and settings opened again in the same folder ask nothing more, and two folders each have their own",
    () =>
      Effect.gen(function* () {
        const othersOwn: ClaudeCodeCommand = {
          name: "site-deploy",
          description: "Deploys the site (project)",
          argumentHint: "[stage]",
        };
        const builtins = commandsOf(askedAnswer).filter(({ builtin }) => builtin === true);
        const playback = askedPerFolder({
          answerIn: (workingFolder) =>
            workingFolder === otherFolder
              ? { ...present(askedAnswer), commands: [othersOwn, ...builtins] }
              : undefined,
        });
        const client = yield* connectedOn(playback.sdk);
        const first = yield* startSession(client);
        const inOtherFolder = yield* startSession(client, otherFolder);

        const inFirst = yield* (yield* followSettings(client, first)).until(declaresCommands);
        const inOther = yield* (yield* followSettings(client, inOtherFolder)).until(
          declaresCommands,
        );
        const second = yield* startSession(client);
        const inSecond = yield* (yield* followSettings(client, second)).until(declaresCommands);
        const reopened = yield* (yield* followSettings(client, first)).until(declaresCommands);

        assert.deepStrictEqual(playback.asked, [folder, otherFolder]);
        assert.deepStrictEqual(
          namesOf(inFirst),
          commandsOf(askedAnswer).map(({ name }) => name),
        );
        assert.deepStrictEqual(namesOf(inOther), [
          othersOwn.name,
          ...builtins.map(({ name }) => name),
        ]);
        assert.notInclude(namesOf(inOther), foldersOwn);
        assert.notInclude(namesOf(inFirst), othersOwn.name);
        assert.deepStrictEqual(namesOf(inSecond), namesOf(inFirst));
        assert.deepStrictEqual(namesOf(reopened), namesOf(inFirst));
      }),
  );

  it.effect(
    "a Turn's start in the folder replaces them with the commands of its own start-up answer, there only, and the folder's own command sent is answered as Claude Code ran it",
    () =>
      Effect.gen(function* () {
        // Asked without a message, Claude Code is told to answer with its own commands alone.
        const builtins = commandsOf(askedAnswer).filter(({ builtin }) => builtin === true);
        const playback = askedPerFolder({
          answerIn: () => ({ ...present(askedAnswer), commands: builtins }),
        });
        const client = yield* connectedOn(playback.sdk);
        const sessionId = yield* startSession(client);
        const inOtherFolder = yield* startSession(client, otherFolder);
        const settings = yield* followSettings(client, sessionId);
        const asked = yield* settings.until(declaresCommands);
        const other = yield* followSettings(client, inOtherFolder);
        yield* other.until(declaresCommands);

        yield* send(client, sessionId, ownCommandSent);
        const items = yield* playUntilTheTurnEnded(client, sessionId);
        const afterTheTurn = yield* settings.until((told) => namesOf(told).includes(foldersOwn));
        const otherAfter = yield* other.until(declaresCommands);

        assert.notInclude(namesOf(asked), foldersOwn);
        assert.deepStrictEqual(
          afterTheTurn.declared.slashCommands,
          commandsOf(turnsAnswer).map(declaredOf),
        );
        assert.deepStrictEqual(namesOf(otherAfter), namesOf(asked));
        assert.deepStrictEqual(
          items.map(({ content }) =>
            content._tag === "UserMessage" || content._tag === "AnswerText"
              ? [content._tag, content.text]
              : [content._tag],
          ),
          [
            ["UserMessage", ownCommandSent],
            ["AnswerText", "hello Ada"],
          ],
        );
      }),
  );

  it.effect("Claude Code's message that its commands changed replaces them in the folder", () =>
    Effect.gen(function* () {
      const added: ClaudeCodeCommand = {
        name: "scratch-farewell",
        description: "Says goodbye (project)",
        argumentHint: "<name>",
      };
      const changed = [...commandsOf(turnsAnswer), added];
      // The commands as the Agent SDK's type of the message gives them.
      const listed = changed.map(({ aliases, argumentHint = "", description = "", ...rest }) => ({
        ...rest,
        description,
        argumentHint,
        ...(aliases === undefined ? null : { aliases: [...aliases] }),
      }));
      const playback = askedPerFolder({
        // Claude Code reports the change as a file of a command is added while its query runs,
        // here just before its result.
        edit: (lines) => [
          ...lines.slice(0, -1),
          {
            t: 3926,
            out: {
              type: "system",
              subtype: "commands_changed",
              commands: listed,
              uuid: "00000000-0000-4000-8000-000000000068",
              session_id: "a7a6c3d0-bbe5-4087-abbe-4e1a0d534a58",
            } satisfies SDKMessage,
          },
          ...lines.slice(-1),
        ],
      });
      const client = yield* connectedOn(playback.sdk);
      const sessionId = yield* startSession(client);
      const settings = yield* followSettings(client, sessionId);
      yield* settings.until(declaresCommands);

      yield* send(client, sessionId, ownCommandSent);
      yield* playUntilTheTurnEnded(client, sessionId);
      const afterTheChange = yield* settings.until((told) => namesOf(told).includes(added.name));

      assert.deepStrictEqual(afterTheChange.declared.slashCommands, changed.map(declaredOf));
    }),
  );

  it.effect(
    "an answer asked without a message that comes after a Turn reported its commands changed declares the Harness Options and leaves the commands",
    () =>
      Effect.gen(function* () {
        const added: ClaudeCodeCommand = {
          name: "scratch-farewell",
          description: "Says goodbye (project)",
          argumentHint: "<name>",
        };
        const playback = askedPerFolder({
          // The Turn's process gives no start-up answer that is read, and reports a change.
          edit: (lines) => [
            ...lines.slice(0, -1).filter((line) => !("startUp" in line)),
            {
              t: 3926,
              out: {
                type: "system",
                subtype: "commands_changed",
                commands: [
                  {
                    name: added.name,
                    description: "Says goodbye (project)",
                    argumentHint: "<name>",
                  },
                ],
                uuid: "00000000-0000-4000-8000-000000000068",
                session_id: "a7a6c3d0-bbe5-4087-abbe-4e1a0d534a58",
              } satisfies SDKMessage,
            },
            ...lines.slice(-1),
          ],
        });
        const late = replayRecording(recording);
        const client = yield* connectedOn({
          ...playback.sdk,
          // Asked without a message, Claude Code answers only after the Turn.
          startUp: (workingFolder) =>
            Effect.andThen(Effect.sleep("20 seconds"), late.startUp(workingFolder)),
        });
        const sessionId = yield* startSession(client);
        const settings = yield* followSettings(client, sessionId);

        yield* send(client, sessionId, ownCommandSent);
        yield* playUntilTheTurnEnded(client, sessionId);
        const changed = yield* settings.until((told) => namesOf(told).includes(added.name));
        const afterTheAskedAnswer = yield* settings.until(
          (told) => told.declared.options.length > 0,
        );

        assert.deepStrictEqual(changed.declared.options, []);
        assert.deepStrictEqual(namesOf(changed), [added.name]);
        assert.deepStrictEqual(namesOf(afterTheAskedAnswer), [added.name]);
      }),
  );

  it.effect(
    "a list past the limits is cut to them where it enters: the first 1,000 commands, each name, other name and description cut at 200 characters, and each hint at 100",
    () =>
      Effect.gen(function* () {
        const tooMany: ReadonlyArray<ClaudeCodeCommand> = Array.from(
          { length: slashCommandLimits.commands + 1 },
          (_, place) => ({
            name: `${place}-${long("n", 300)}`,
            description: long("d", 300),
            argumentHint: long("h", 150),
            aliases: [long("a", 300)],
          }),
        );
        const playback = askedPerFolder({
          answerIn: () => ({ ...present(askedAnswer), commands: tooMany }),
        });
        const client = yield* connectedOn(playback.sdk);
        const sessionId = yield* startSession(client);

        const declared = (yield* (yield* followSettings(client, sessionId)).until(declaresCommands))
          .declared.slashCommands;

        assert.strictEqual(declared.length, slashCommandLimits.commands);
        assert.deepStrictEqual(
          declared.at(-1),
          new SlashCommand({
            name: `999-${long("n", 196)}`,
            description: long("d", 200),
            argumentHint: long("h", 100),
            otherNames: [long("a", 200)],
            origin: "user",
          }),
        );
      }),
  );

  it.effect(
    "a Turn on a Claude Code process that runs already, the user's and one Claude Code starts by itself, declares again what that process declared, in place of what another Session's Turn in the folder declared meanwhile",
    () =>
      Effect.gen(function* () {
        // Two Sessions of one folder, each with a command in the background that keeps its
        // process; each process lists a command of its own as it starts.
        const background = "background-command-finished";
        const [startsTheCommand = "", meanwhile = ""] = recordedMessages(background);
        const played = replayRecording(background);
        let started = 0;
        const sdk: AgentSdk = {
          ...played,
          query: (params) =>
            Effect.map(played.query(params), (running) => {
              started += 1;
              return listing(running, ownOf(started === 1 ? "first-process" : "second-process"));
            }),
        };
        const client = yield* connectedOn(sdk);
        const first = yield* startSession(client);
        const second = yield* startSession(client);
        const settings = yield* followSettings(client, first);

        yield* send(client, first, startsTheCommand);
        yield* playUntilTheTurnEnded(client, first);
        yield* settings.until((told) => namesOf(told).includes("first-process"));
        yield* send(client, second, startsTheCommand);
        yield* playUntilTheTurnEnded(client, second);
        yield* settings.until((told) => namesOf(told).includes("second-process"));
        yield* send(client, first, meanwhile);
        yield* playUntilTheTurnEnded(client, first, 2);
        yield* settings.until((told) => namesOf(told).includes("first-process"));
        yield* send(client, second, meanwhile);
        yield* playUntilTheTurnEnded(client, second, 2);
        // The commands end, and Claude Code starts a Turn by itself for each notice.
        yield* playUntilTheTurnEnded(client, first, 3);
        yield* playUntilTheTurnEnded(client, second, 3);

        // What the folder was told to hold, each time it changed.
        const lists = settings.all
          .map((told) => namesOf(told).join())
          .filter((names, place, told) => names !== told[place - 1]);
        assert.deepStrictEqual(lists, [
          "",
          "first-process",
          "second-process",
          "first-process",
          "second-process",
          "first-process",
          "second-process",
        ]);
        assert.strictEqual(started, 2);
      }),
  );

  it.effect("declares no Slash Command while Claude Code gives no start-up answer", () =>
    Effect.gen(function* () {
      const sdk = replayRecording(recording);
      const client = yield* connectedOn({ ...sdk, startUp: () => Effect.never });
      const sessionId = yield* startSession(client);

      const settings = yield* followSettings(client, sessionId);
      const later = yield* settings.afterAMinute;

      assert.deepStrictEqual(later.declared.slashCommands, []);
    }),
  );
});
