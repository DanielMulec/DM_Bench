/**
 * What becomes of a message whose Host was killed after its first mark and before Claude Code read it
 * (#106): it may have been read, as far as DM Bench knows, so it goes to nothing again (ADR 0025).
 */
import { SessionItemId } from "@dm-bench/core/shapes";
import type { WholeSession } from "@dm-bench/core/shapes";
import { databaseFileName } from "@dm-bench/core/host";
import { killableHost } from "@dm-bench/core/test-killable-host";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { replayRecording } from "./recordings.ts";
import { completingEach } from "./test-support/hand-overs.ts";
import {
  connect,
  hostOn,
  playUntil,
  send,
  startSession,
  throwawayDataFolder,
  turnsEnded,
  untilStill,
  wholeOf,
} from "./test-support/next-message.ts";

const plainAnswer = "plain-text-answer";

type HandOver = "no row" | { readonly firstMark: boolean; readonly secondMark: boolean };

const handOverOf = (dataFolder: string, message: SessionItemId): HandOver => {
  const db = new DatabaseSync(join(dataFolder, databaseFileName));
  try {
    const marks = db
      .prepare("SELECT handing_at, confirmed_at FROM message_hand_overs WHERE item_id = ?")
      .get(message);
    return marks === undefined
      ? "no row"
      : { firstMark: marks["handing_at"] !== null, secondMark: marks["confirmed_at"] !== null };
  } finally {
    db.close();
  }
};

const messagesIn = (whole: WholeSession) =>
  whole.items.flatMap(({ closing, content }) =>
    content._tag === "UserMessage"
      ? [{ text: content.text, closing, hidden: content.backInQueue }]
      : [],
  );

describe("a Host killed between a message's first mark and Claude Code reading it", () => {
  it.effect(
    "leaves it an ordinary message, handed to nothing at the next start nor once the queue is released",
    () =>
      Effect.gen(function* () {
        const dataFolder = yield* throwawayDataFolder;
        const program = join(import.meta.dirname, "test-support/never-reading-host.ts");
        const { client: before, kill } = yield* killableHost(dataFolder, undefined, { program });
        const sessionId = yield* startSession(before, plainAnswer);
        const inDoubt = yield* send(before, sessionId, "In doubt.");
        yield* untilStill(before, sessionId, () => {
          const handOver = handOverOf(dataFolder, inDoubt);
          return handOver !== "no row" && handOver.firstMark;
        });
        const queued = { sessionId, itemId: SessionItemId.make(randomUUID()), text: "Queued." };
        yield* before.SendMessage({ ...queued, queue: true });
        const handOvers = () => [inDoubt, queued.itemId].map((id) => handOverOf(dataFolder, id));
        const asSetUp = [{ firstMark: true, secondMark: false }, "no row"];
        assert.deepStrictEqual(handOvers(), asSetUp);
        const signal = yield* kill;
        assert.deepStrictEqual(handOvers(), asSetUp);

        const claude = completingEach(replayRecording(plainAnswer));
        const client = yield* connect(yield* hostOn(dataFolder, claude.sdk));
        yield* TestClock.adjust("1 minute");
        const atTheStart = yield* wholeOf(client, sessionId);
        const readAtTheStart = [...claude.read];
        yield* send(client, sessionId, "Now.");
        const released = yield* playUntil(client, sessionId, turnsEnded(3));

        assert.strictEqual(signal, "SIGKILL");
        assert.deepStrictEqual(messagesIn(atTheStart), [
          { text: "In doubt.", closing: "cancelled", hidden: false },
        ]);
        assert.deepStrictEqual(
          atTheStart.turns.map(({ end }) => end?.reason),
          ["hostStopped"],
        );
        assert.deepStrictEqual(
          [atTheStart.queue.held, atTheStart.queue.messages.map(({ text }) => text)],
          [true, ["Queued."]],
        );
        assert.deepStrictEqual(readAtTheStart, []);
        assert.deepStrictEqual(
          messagesIn(released).map(({ text }) => text),
          ["In doubt.", "Now.", "Queued."],
        );
        assert.strictEqual(claude.read.length, 2);
        assert.notInclude(JSON.stringify(claude.read), "In doubt.");
        assert.deepStrictEqual(handOverOf(dataFolder, inDoubt), {
          firstMark: true,
          secondMark: false,
        });
      }),
    { timeout: 60_000 },
  );
});
