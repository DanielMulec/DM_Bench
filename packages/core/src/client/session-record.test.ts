import { assert, describe, it } from "@effect/vitest";
import { DateTime, Effect, Stream } from "effect";

import {
  AnswerText,
  ProjectId,
  Session,
  SessionChange,
  SessionId,
  SessionItem,
  SessionItemId,
  WholeSession,
} from "../shapes.ts";
import type { SessionUpdate } from "../shapes.ts";
import { followSession } from "./session-record.ts";

const sessionId = SessionId.make("a-session");
const session = (newestChange: number) =>
  new Session({
    id: sessionId,
    projectId: ProjectId.make("a-project"),
    newestChange,
    changedAt: DateTime.makeUnsafe(newestChange),
  });
const answer = (text: string) =>
  new SessionItem({
    id: SessionItemId.make("the-answer"),
    rawId: null,
    turnId: null,
    closing: null,
    position: 0,
    subagent: null,
    content: new AnswerText({ text }),
  });
const whole = (newestChange: number, text: string) =>
  new WholeSession({ session: session(newestChange), items: [answer(text)], turns: [] });
const change = (number: number, text: string) =>
  new SessionChange({ number, items: [answer(text)], turns: [] });

const textOf = (items: ReadonlyArray<SessionItem>) =>
  items.map((item) => (item.content._tag === "AnswerText" ? item.content.text : ""));

describe("following a Session", () => {
  it.effect("applies each change in the order of its number", () =>
    Effect.gen(function* () {
      const held = yield* followSession(
        Stream.make<Array<SessionUpdate>>(whole(4, "Hel"), change(5, "Hello"), change(6, "Hello!")),
      ).pipe(Stream.runCollect);

      assert.deepStrictEqual(
        held.map((record) => [record.newestChange, textOf(record.items)]),
        [
          [4, ["Hel"]],
          [5, ["Hello"]],
          [6, ["Hello!"]],
        ],
      );
    }),
  );

  it.effect("opens the Session afresh when a change's number is not the next one", () =>
    Effect.gen(function* () {
      const opened: Array<ReadonlyArray<SessionUpdate>> = [
        [whole(4, "Hel"), change(6, "Hello!"), change(7, "never applied")],
        [whole(6, "Hello!"), change(7, "Hello!!")],
      ];
      let opens = 0;
      const open = Stream.suspend(() => Stream.fromIterable(opened[opens++] ?? []));

      const held = yield* followSession(open).pipe(Stream.runCollect);

      assert.strictEqual(opens, 2);
      assert.deepStrictEqual(
        held.map((record) => [record.newestChange, textOf(record.items)]),
        [
          [4, ["Hel"]],
          [6, ["Hello!"]],
          [7, ["Hello!!"]],
        ],
      );
    }),
  );
});
