import { linkToHost } from "@dm-bench/core/client";
import { startHost } from "@dm-bench/core/host";
import { SessionId, SessionItemId } from "@dm-bench/core/shapes";
import type { SessionUpdate } from "@dm-bench/core/shapes";
import { assert, describe, it } from "@effect/vitest";
import { Cause, Effect, Exit, Fiber, Option, Queue, Redacted } from "effect";
import { TestClock } from "effect/testing";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onTestFinished, vi } from "vite-plus/test";

import { agentSdkSearching } from "../src/host.ts";
import { liveSentAgain } from "./sent-again-journey.ts";
import {
  isMessageFrame,
  messagesSentBy,
  sentAndAnswered,
  userEntriesIn,
  withinThreeMinutes,
} from "./sent-again-steps.ts";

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
        if (!isMessageFrame(data)) {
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

/**
 * Has the Host never hear of the request of that name, so that its reply does not come, on a
 * connection that lives on: its pings are answered at once, whatever the test clock says.
 */
const withNoReplyTo = (name: string) => {
  const asked = Promise.withResolvers<WebSocket>();
  const Native = globalThis.WebSocket;
  vi.stubGlobal(
    "WebSocket",
    class extends Native {
      override send(data: Parameters<WebSocket["send"]>[0]) {
        if (typeof data === "string" && data.includes(`"tag":"${name}"`)) {
          asked.resolve(this);
          return;
        }
        if (typeof data === "string" && data.includes('"_tag":"Ping"')) {
          this.dispatchEvent(new MessageEvent("message", { data: '{"_tag":"Pong"}' }));
          return;
        }
        super.send(data);
      }
    },
  );
  onTestFinished(() => void vi.unstubAllGlobals());
  return asked.promise;
};

const canBeReached = (url: string) =>
  Effect.callback<boolean>((resume) => {
    const socket = connect(Number(new URL(url).port), "127.0.0.1");
    socket.once("connect", () => {
      socket.destroy();
      resume(Effect.succeed(true));
    });
    socket.once("error", () => resume(Effect.succeed(false)));
  });

const failureOf = <A, E>(exit: Exit.Exit<A, E>) =>
  Exit.isFailure(exit) ? Option.getOrUndefined(Cause.findErrorOption(exit.cause)) : undefined;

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
      }).pipe(withinThreeMinutes, Effect.forkChild);
      yield* Effect.promise(() => dialledAgain);

      yield* TestClock.adjust(179_999);
      assert.isUndefined(checking.pollUnsafe());
      assert.isFalse(released);
      yield* TestClock.adjust(1);
      const ended = yield* Fiber.await(checking);

      assert.strictEqual(failureOf(ended)?._tag, "TimeoutError");
      assert.isTrue(released);
    }),
  );

  it.effect("fails after three minutes with no reply while it sets up, and ends its Host", () =>
    Effect.gen(function* () {
      const asked = withNoReplyTo("ChangeBenchSettings");
      const checking = yield* Effect.forkChild(liveSentAgain(agentSdkSearching(() => "")));
      const socket = yield* Effect.promise(() => asked);

      yield* TestClock.adjust(179_999);
      assert.isUndefined(checking.pollUnsafe());
      assert.isTrue(yield* canBeReached(socket.url));
      yield* TestClock.adjust(1);

      assert.strictEqual(failureOf(yield* Fiber.await(checking))?._tag, "TimeoutError");
      assert.notStrictEqual(socket.readyState, WebSocket.OPEN);
      assert.isFalse(yield* canBeReached(socket.url));
    }),
  );

  const payload = { sessionId: "a-session", itemId: "an-item", text };

  it.effect("reads what the frames of messages send, and tells them from every other frame", () =>
    Effect.gen(function* () {
      const message = frame("SendMessage", payload);

      assert.deepStrictEqual(yield* messagesSentBy([message, message]), [payload, payload]);
      assert.isTrue(isMessageFrame(message));
      for (const other of [
        frame("RenameSession", { ...payload, title: text }),
        JSON.stringify({ _tag: "Ack", requestId: "1" }),
        text,
        new Uint8Array(),
      ]) {
        assert.isFalse(isMessageFrame(other));
      }
    }),
  );

  const { sessionId: _, ...withoutSession } = payload;
  for (const [flaw, malformed] of [
    ["no request id", { _tag: "Request", tag: "SendMessage", payload }],
    ["another kind", { _tag: "Ack", id: "1", tag: "SendMessage", payload }],
    ["no payload", { _tag: "Request", id: "1", tag: "SendMessage" }],
    ["no Session", { _tag: "Request", id: "1", tag: "SendMessage", payload: withoutSession }],
    [
      "no item id",
      { _tag: "Request", id: "1", tag: "SendMessage", payload: { ...payload, itemId: undefined } },
    ],
    [
      "a text that is none",
      { _tag: "Request", id: "1", tag: "SendMessage", payload: { ...payload, text: [text] } },
    ],
  ] as const) {
    it.effect(`refuses a message's frame with ${flaw}, also beside a valid one`, () =>
      Effect.gen(function* () {
        const sent = JSON.stringify(malformed);

        assert.isTrue(isMessageFrame(sent));
        const read = yield* Effect.exit(messagesSentBy([frame("SendMessage", payload), sent]));
        assert.strictEqual(failureOf(read)?._tag, "SchemaError");
      }),
    );
  }

  it.effect("reads the user's entries of a conversation, and not what only names their text", () =>
    Effect.gen(function* () {
      const entries = yield* userEntriesIn([
        line("user", text),
        line("user", [
          { type: "text", text: "Look: " },
          { type: "image", source: {} },
          { type: "text", text: "a tea." },
        ]),
        line("user", [{ type: "tool_result", content: text }]),
        line("assistant", [{ type: "text", text }]),
        JSON.stringify({ type: "queue-operation", content: text }),
        JSON.stringify({ type: "api-request-blob", message: { role: "user" } }),
        "",
      ]);

      assert.deepStrictEqual(entries, [
        { uuid: "user-id", text },
        { uuid: "user-id", text: "Look: a tea." },
        { uuid: "user-id", text: "" },
      ]);
    }),
  );

  const message = { role: "user", content: text };
  for (const [flaw, malformed] of [
    ["without an id", JSON.stringify({ type: "user", message })],
    ["whose text block has no text", line("user", [{ type: "text" }])],
    ["whose text block has a text that is none", line("user", [{ type: "text", text: [text] }])],
    ["without a message", JSON.stringify({ type: "user", uuid: "another-id" })],
    ["without a type", JSON.stringify({ uuid: "another-id", message })],
    ["cut short", line("user", text).slice(0, -1)],
  ] as const) {
    it.effect(`refuses a conversation with a user's line ${flaw} beside a valid one`, () =>
      Effect.gen(function* () {
        const read = yield* Effect.exit(userEntriesIn([line("user", text), malformed]));

        assert.strictEqual(failureOf(read)?._tag, "SchemaError");
      }),
    );
  }
});
