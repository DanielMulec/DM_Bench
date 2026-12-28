/**
 * A message with images behind the Host's connection: a real Host on a throwaway Data Folder,
 * with recordings of the real Claude Code shown an image with a question and an image alone,
 * played where the Agent SDK would deliver its messages, and the images stored over HTTP as the
 * Window stores them. Time passes on the test clock only, apart from the connection's own pings
 * and time limits.
 */
import { connectToHost, hostImagesOf } from "@dm-bench/core/client";
import type { HostClient } from "@dm-bench/core/client";
import { databaseFileName, startHost } from "@dm-bench/core/host";
import type { RunningHost } from "@dm-bench/core/host";
import { SessionItemId } from "@dm-bench/core/shapes";
import type { SessionId, SessionItem, SessionUpdate } from "@dm-bench/core/shapes";
import { NodeFileSystem } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { Effect, FileSystem, Option, Queue, Redacted, Stream } from "effect";
import { TestClock } from "effect/testing";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { claudeCodeAdapter } from "./host.ts";
import {
  recordedImages,
  recordedMessages,
  recordedSettings,
  recordingThrough,
  replayRecording,
} from "./recordings.ts";
import type { Entry } from "./recordings.ts";

const access = Redacted.make("the-windows-access-for-this-test");
const described = "image-described";
const alone = "image-alone";
const intoTurn = "image-into-turn";
const folder = "/Users/someone/code/app";

const throwawayFolder = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.makeTempDirectoryScoped({ prefix: "dm-bench-images-" });
}).pipe(Effect.provide(NodeFileSystem.layer));

const connect = (host: RunningHost) => TestClock.withLive(connectToHost({ url: host.url, access }));

/** A Host whose Claude Code plays the recording, with every entry the Harness Adapter handed and got. */
const hostPlaying = Effect.fnUntraced(function* (recording: string) {
  const dataFolder = yield* throwawayFolder;
  const entries: Array<Entry> = [];
  const host = yield* startHost({
    dataFolder,
    port: 0,
    access,
    modules: [claudeCodeAdapter({ sdk: recordingThrough(replayRecording(recording), entries) })],
  });
  return { host, dataFolder, entries };
});

const follow = Effect.fnUntraced(function* (client: HostClient, sessionId: SessionId) {
  const received = yield* Queue.unbounded<SessionUpdate>();
  yield* client.OpenSession({ sessionId }).pipe(
    Stream.runForEach((update) => Queue.offer(received, update)),
    Effect.forkScoped,
  );
  return received;
});

/** Each Session Item as saved last, once the Session's Turn has ended. */
const playUntilEnded = Effect.fnUntraced(function* (received: Queue.Queue<SessionUpdate>) {
  const updates: Array<SessionUpdate> = [];
  const ended = () => updates.some((update) => update.turns.some((turn) => turn.end !== null));
  while (!ended()) {
    updates.push(...(yield* Queue.clear(received)));
    yield* TestClock.adjust("100 millis");
  }
  return [
    ...new Map(
      updates.flatMap((update) => update.items).map((item) => [item.id, item] as const),
    ).values(),
  ].toSorted((a, b) => a.position - b.position);
});

/** Plays the recording's first message, with its images stored over HTTP first. */
const playFirstMessage = Effect.fnUntraced(function* (recording: string) {
  const { dataFolder, entries, host } = yield* hostPlaying(recording);
  const client = yield* connect(host);
  const project = yield* client.ProjectForFolder({ folder });
  const { id: sessionId } = yield* client.StartSession({ projectId: project.id });
  const { permissionMode, plan } = recordedSettings(recording);
  yield* client.ChangeSessionSettings({ sessionId, permissionMode, plan });
  const received = yield* follow(client, sessionId);
  const [images = []] = recordedImages(recording);
  const stored = yield* Effect.forEach(images, ({ base64 }) =>
    hostImagesOf({ url: host.url, access }).store(Buffer.from(base64, "base64")),
  );
  const [message = ""] = recordedMessages(recording);
  yield* client.SendMessage({
    sessionId,
    itemId: SessionItemId.make(randomUUID()),
    text: message,
    images: stored.map(({ id }) => id),
  });
  const items = yield* playUntilEnded(received);
  yield* TestClock.adjust("1 minute");
  const list = Option.getOrThrow(yield* client.OpenList().pipe(Stream.runHead));
  const row =
    list._tag === "WholeList"
      ? list.projects.flatMap(({ sessions }) => sessions).find(({ id }) => id === sessionId)
      : undefined;
  return { dataFolder, entries, items, stored, title: row?.title, base64: images[0]?.base64 };
});

const blocksHanded = (entries: ReadonlyArray<Entry>) =>
  entries.flatMap((entry) =>
    "in" in entry
      ? [
          typeof entry.in.message.content === "string"
            ? ["text"]
            : entry.in.message.content.map((block) => block.type),
        ]
      : [],
  );

const answerOf = (items: ReadonlyArray<SessionItem>) =>
  items.flatMap((item) => (item.content._tag === "AnswerText" ? [item.content.text] : [])).join("");

describe("a message with an image, through Claude Code", () => {
  it.effect(
    "is saved with the image's id, type and size, handed to Claude Code as an image block before its text, and described by the Model",
    () =>
      Effect.gen(function* () {
        const { base64, dataFolder, entries, items, stored } = yield* playFirstMessage(described);

        const message = items.find((item) => item.content._tag === "UserMessage");
        assert.deepStrictEqual(
          message?.content._tag === "UserMessage"
            ? [message.content.text, message.content.images]
            : undefined,
          ["Describe this image in one short sentence.", stored],
        );
        assert.deepStrictEqual(
          stored.map(({ type }) => type),
          ["image/png"],
        );
        assert.deepStrictEqual(blocksHanded(entries), [["image", "text"]]);
        // Claude Code sent its copy of the message back under the id it was handed in under.
        assert.strictEqual(message?.rawId, message?.id);
        assert.include(answerOf(items).toLowerCase(), "red circle");
        // Claude Code's copy of the message, which carries the image's bytes, is read for
        // nothing but that it was taken: no saved record holds the bytes.
        assert.notInclude(
          readFileSync(join(dataFolder, databaseFileName)).toString("latin1"),
          base64?.slice(0, 40) ?? "the recording's image",
        );
      }),
  );

  it.effect(
    "of an image alone is handed to Claude Code as the image block alone, gives no title and starts no title call",
    () =>
      Effect.gen(function* () {
        const { entries, items, title } = yield* playFirstMessage(alone);

        assert.deepStrictEqual(blocksHanded(entries), [["image"]]);
        assert.isNull(title);
        assert.isFalse(entries.some((entry) => "titleCall" in entry));
        assert.include(answerOf(items).toLowerCase(), "red circle");
        const message = items.find((item) => item.content._tag === "UserMessage");
        assert.strictEqual(
          message?.content._tag === "UserMessage" ? message.content.text : null,
          "",
        );
      }),
  );

  it.effect(
    "sent into a running Turn is saved in that Turn with the image's id, type and size, handed to Claude Code as an image block before its text, and described by the Model",
    () =>
      Effect.gen(function* () {
        const { entries, host } = yield* hostPlaying(intoTurn);
        const client = yield* connect(host);
        const project = yield* client.ProjectForFolder({ folder });
        const { id: sessionId } = yield* client.StartSession({ projectId: project.id });
        const { permissionMode, plan } = recordedSettings(intoTurn);
        yield* client.ChangeSessionSettings({ sessionId, permissionMode, plan });
        const received = yield* follow(client, sessionId);
        const [first = "", second = ""] = recordedMessages(intoTurn);
        const [, images = []] = recordedImages(intoTurn);
        yield* client.SendMessage({
          sessionId,
          itemId: SessionItemId.make(randomUUID()),
          text: first,
          images: [],
        });
        const before: Array<SessionUpdate> = [];
        const toolRuns = () =>
          before
            .flatMap((update) => update.items)
            .some((item) => item.content._tag === "ToolCall" && item.closing === null);
        while (!toolRuns()) {
          before.push(...(yield* Queue.clear(received)));
          yield* TestClock.adjust("100 millis");
        }
        const stored = yield* Effect.forEach(images, ({ base64 }) =>
          hostImagesOf({ url: host.url, access }).store(Buffer.from(base64, "base64")),
        );
        const sentId = SessionItemId.make(randomUUID());
        yield* client.SendMessage({
          sessionId,
          itemId: sentId,
          text: second,
          images: stored.map(({ id }) => id),
        });
        const items = yield* playUntilEnded(received);

        const sent = items.find((item) => item.id === sentId);
        const runningTurn = before
          .flatMap((update) => update.items)
          .find((item) => item.content._tag === "ToolCall")?.turnId;
        assert.deepStrictEqual(
          sent?.content._tag === "UserMessage"
            ? [sent.content.text, sent.content.images, sent.closing, sent.rawId]
            : undefined,
          [second, stored, "completed", sentId],
        );
        assert.strictEqual(sent?.turnId, runningTurn);
        assert.deepStrictEqual(
          stored.map(({ type }) => type),
          ["image/png"],
        );
        assert.deepStrictEqual(blocksHanded(entries), [["text"], ["image", "text"]]);
        assert.include(answerOf(items).toLowerCase(), "red circle");
      }),
  );
});
