import { askAgainOnceBack } from "@dm-bench/core/client";
import { HostRpcs } from "@dm-bench/core/shapes";
import type { SessionUpdate } from "@dm-bench/core/shapes";
import { Effect, Option, Queue, Schema } from "effect";

import { heldOf } from "./held.ts";

const decodeTag = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ tag: Schema.Literal("SendMessage") })),
);

/** Whether a WebSocket frame is one that sends a message, be it well formed or not. */
export const isMessageFrame = (frame: unknown): boolean => Option.isSome(decodeTag(frame));

const sendMessage = HostRpcs.requests.get("SendMessage");
if (sendMessage?._tag !== "SendMessage") {
  throw new Error("The Host has no request named SendMessage.");
}

const MessageFrame = Schema.fromJsonString(
  Schema.TaggedStruct("Request", {
    id: Schema.Union([Schema.String, Schema.Finite]),
    tag: Schema.Literal("SendMessage"),
    payload: Schema.toCodecJson(sendMessage.payloadSchema),
    headers: Schema.Array(Schema.Tuple([Schema.String, Schema.String])),
    isNotification: Schema.optionalKey(Schema.Literal(true)),
    discard: Schema.optionalKey(Schema.Literal(true)),
    traceId: Schema.optionalKey(Schema.String),
    spanId: Schema.optionalKey(Schema.String),
    sampled: Schema.optionalKey(Schema.Boolean),
  }),
);

/** What the frames of `isMessageFrame` send. It fails when one of them is malformed. */
export const messagesSentBy = Effect.fnUntraced(function* (frames: ReadonlyArray<unknown>) {
  const sent = yield* Schema.decodeUnknownEffect(Schema.Array(MessageFrame))(frames);
  return sent.map(({ payload }) => payload);
});

const Line = Schema.fromJsonString(Schema.Struct({ type: Schema.String }));

const TextBlock = Schema.Struct({ type: Schema.Literal("text"), text: Schema.String });
const OtherBlock = Schema.Struct({
  type: Schema.String.check(Schema.makeFilter((type) => type !== "text")),
});
const UserLine = Schema.fromJsonString(
  Schema.Struct({
    type: Schema.Literal("user"),
    uuid: Schema.String,
    message: Schema.Struct({
      role: Schema.Literal("user"),
      content: Schema.Union([Schema.String, Schema.Array(Schema.Union([TextBlock, OtherBlock]))]),
    }),
  }),
);

const textIn = (content: (typeof UserLine.Type)["message"]["content"]): string =>
  typeof content === "string"
    ? content
    : content.map((block) => ("text" in block ? block.text : "")).join("");

/** Fails when a line has no type, or is a user's and malformed. */
export const userEntriesIn = Effect.fnUntraced(function* (lines: ReadonlyArray<string>) {
  const written = lines.filter((line) => line !== "");
  const typed = yield* Schema.decodeEffect(Schema.Array(Line))(written);
  const users = written.filter((_, index) => typed[index]?.type === "user");
  const entries = yield* Schema.decodeEffect(Schema.Array(UserLine))(users);
  return entries.map(({ message, uuid }) => ({ uuid, text: textIn(message.content) }));
});

const answered = (updates: ReadonlyArray<SessionUpdate>): boolean => {
  const turns = [...heldOf(updates).turns.values()];
  return turns.length > 0 && turns.every((turn) => turn.end !== null);
};

/** Sends the message as the Window does, and gives what the Session was told until its Turns ended. */
export const sentAndAnswered = <A, E>(
  message: Pick<Parameters<typeof askAgainOnceBack<A, E>>[0], "ask" | "connectionOpen">,
  received: Queue.Dequeue<SessionUpdate>,
) =>
  Effect.gen(function* () {
    yield* askAgainOnceBack(message);
    const updates: Array<SessionUpdate> = [];
    while (!answered(updates)) {
      updates.push(yield* Queue.take(received));
    }
    return updates;
  });

/** Gives up a live journey after three minutes, wherever it is then, and lets go of all it holds. */
export const withinThreeMinutes = <A, E, R>(journey: Effect.Effect<A, E, R>) =>
  journey.pipe(Effect.scoped, Effect.timeout("3 minutes"));
