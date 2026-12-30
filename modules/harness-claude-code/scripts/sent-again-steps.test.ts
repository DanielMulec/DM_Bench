import { linkToHost } from "@dm-bench/core/client";
import { startHost } from "@dm-bench/core/host";
import { SessionId, SessionItemId } from "@dm-bench/core/shapes";
import type { SessionUpdate } from "@dm-bench/core/shapes";
import { assert, describe, it } from "@effect/vitest";
import { Cause, Effect, Exit, Fiber, Option, Queue, Redacted } from "effect";
import { TestClock } from "effect/testing";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onTestFinished, vi } from "vite-plus/test";

import { messageSentBy, sentAndAnswered, userEntriesIn } from "./sent-again-steps.ts";

const access = Redacted.make("the-access-of-this-test");
const text = "Reply with the single word lighthouse.";

/** Has the connection close in place of sending the first message, and no other one to be had. */
const cutForGoodAtTheMessage = () => {
  const dialledAgain = Promise.withResolvers<void>();
  let cut = false;
  const Native = globalThis.WebSocket;
  vi.stubGlobal(
    "WebSocket",
    class extends Native {
      constructor(...[url, protocols]: ConstructorParameters<typeof WebSocket>) {
        super(cut ? new URL("/nowhere", url) : url, protocols);
        if (cut) {
          dialledAgain.resolve();
        }
      }

      override send(data: Parameters<WebSocket["send"]>[0]) {
        if (Option.isNone(messageSentBy(data))) {
          super.send(data);
          return;
        }
        cut = true;
        this.close();
      }
    },
  );
  onTestFinished(() => void vi.unstubAllGlobals());
  return dialledAgain.promise;
};

const dataFolder = Effect.acquireRelease(
  Effect.sync(() => mkdtempSync(join(tmpdir(), "dm-bench-sent-again-test-"))),
  (folder) => Effect.sync(() => rmSync(folder, { recursive: true, force: true })),
);

const frame = (tag: string, payload: object) =>
  JSON.stringify({ _tag: "Request", id: "1", tag, payload, headers: [] });

const line = (type: string, content: unknown) =>
  JSON.stringify({ type, uuid: `${type}-id`, message: { role: type, content } });

describe("the live check of a message sent again", () => {
  it.effect("fails after three minutes with no connection to be had, and lets go of its own", () =>
    Effect.gen(function* () {
      const host = yield* startHost({
        dataFolder: yield* dataFolder,
        port: 0,
        access,
        modules: [],
      });
      const dialledAgain = cutForGoodAtTheMessage();
      let released = false;
      const checking = yield* Effect.gen(function* () {
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            released = true;
          }),
        );
        const { client, connectionOpen } = yield* TestClock.withLive(
          linkToHost({ url: host.url, access }),
        );
        const ask = client.SendMessage({
          sessionId: SessionId.make(randomUUID()),
          itemId: SessionItemId.make(randomUUID()),
          text,
        });
        return yield* sentAndAnswered(
          { ask, connectionOpen },
          yield* Queue.unbounded<SessionUpdate>(),
        );
      }).pipe(Effect.scoped, Effect.forkChild);
      yield* Effect.promise(() => dialledAgain);

      yield* TestClock.adjust(179_999);
      assert.isUndefined(checking.pollUnsafe());
      assert.isFalse(released);
      yield* TestClock.adjust(1);
      const ended = yield* Fiber.await(checking);

      const failure = Exit.isFailure(ended) ? Cause.findErrorOption(ended.cause) : Option.none();
      assert.strictEqual(Option.getOrUndefined(failure)?._tag, "TimeoutError");
      assert.isTrue(released);
    }),
  );

  it("reads a message and its id from the frame that sends it, and from no other", () => {
    const payload = { sessionId: "a-session", itemId: "an-item", text };

    assert.deepStrictEqual(
      messageSentBy(frame("SendMessage", payload)),
      Option.some({ itemId: "an-item", text }),
    );
    assert.isTrue(
      Option.isNone(messageSentBy(frame("RenameSession", { ...payload, title: text }))),
    );
    assert.isTrue(Option.isNone(messageSentBy(frame("SendMessage", { text }))));
    assert.isTrue(Option.isNone(messageSentBy(new Uint8Array())));
  });

  it("reads the user's entries of a conversation, and not what only names their text", () => {
    const entries = userEntriesIn([
      line("user", text),
      line("user", [
        { type: "text", text: "Look: " },
        { type: "image", source: {} },
        { type: "text", text: "a tea." },
      ]),
      line("assistant", [{ type: "text", text }]),
      JSON.stringify({ type: "queue-operation", content: text }),
      "",
    ]);

    assert.deepStrictEqual(entries, [
      { uuid: "user-id", text },
      { uuid: "user-id", text: "Look: a tea." },
    ]);
  });
});
