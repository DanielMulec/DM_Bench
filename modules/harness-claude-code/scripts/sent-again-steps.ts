import { askAgainOnceBack } from "@dm-bench/core/client";
import type { SessionUpdate } from "@dm-bench/core/shapes";
import { Effect, Option, Queue, Schema } from "effect";

import { heldOf } from "./held.ts";

const SendMessageFrame = Schema.fromJsonString(
  Schema.TaggedStruct("Request", {
    tag: Schema.Literal("SendMessage"),
    payload: Schema.Struct({ itemId: Schema.String, text: Schema.String }),
  }),
);
const decodeSendMessage = Schema.decodeUnknownOption(SendMessageFrame);

/** The id and the text of the message a WebSocket frame sends, or nothing for any other frame. */
export const messageSentBy = (frame: unknown) =>
  Option.map(decodeSendMessage(frame), ({ payload }) => payload);

const UserLine = Schema.fromJsonString(
  Schema.Struct({
    type: Schema.Literal("user"),
    uuid: Schema.String,
    message: Schema.Struct({
      content: Schema.Union([
        Schema.String,
        Schema.Array(
          Schema.Struct({ type: Schema.String, text: Schema.optionalKey(Schema.String) }),
        ),
      ]),
    }),
  }),
);
const decodeUserLine = Schema.decodeUnknownOption(UserLine);

const textIn = (content: (typeof UserLine.Type)["message"]["content"]): string =>
  typeof content === "string"
    ? content
    : content.flatMap(({ text, type }) => (type === "text" ? [text ?? ""] : [])).join("");

/** The user's entries in the lines of a conversation file of Claude Code. */
export const userEntriesIn = (lines: ReadonlyArray<string>) =>
  lines.flatMap((line) =>
    Option.toArray(decodeUserLine(line)).map(({ message, uuid }) => ({
      uuid,
      text: textIn(message.content),
    })),
  );

const answered = (updates: ReadonlyArray<SessionUpdate>): boolean => {
  const turns = [...heldOf(updates).turns.values()];
  return turns.length > 0 && turns.every((turn) => turn.end !== null);
};

/**
 * Sends the message as the Window does, and gives what the Session was told until its Turns have
 * ended, all within three minutes.
 */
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
  }).pipe(Effect.timeout("3 minutes"));
