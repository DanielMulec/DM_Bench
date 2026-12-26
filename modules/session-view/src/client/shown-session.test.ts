/**
 * What the session view shows of a Session Record, worked out without React.
 */
import {
  AnswerText,
  ItemSubagent,
  SessionItem,
  SessionItemId,
  ToolCall,
  Turn,
  TurnConversation,
  TurnEnd,
  TurnId,
  UserMessage,
} from "@dm-bench/core/shapes";
import type { ItemContent } from "@dm-bench/core/shapes";
import { DateTime } from "effect";
import { describe, expect, it } from "vite-plus/test";

import { shownSession } from "./shown-session.ts";

const turnId = TurnId.make("a-turn");
const turn = (ended: boolean) =>
  new Turn({
    id: turnId,
    conversation: new TurnConversation({
      id: "a-conversation",
      harness: "a-harness",
      conversationId: null,
    }),
    startedAt: DateTime.makeUnsafe(0),
    end: ended
      ? new TurnEnd({ at: DateTime.makeUnsafe(9000), reason: "completed", message: null })
      : null,
    usage: null,
  });

const item = (
  id: string,
  position: number,
  content: ItemContent,
  subagent: ItemSubagent | null = null,
) =>
  new SessionItem({
    id: SessionItemId.make(id),
    rawId: null,
    turnId,
    closing: "completed",
    position,
    subagent,
    content,
  });

const message = item("the-message", 0, new UserMessage({ text: "Hello", sentBy: "window" }));
const agent = item(
  "the-agent",
  1,
  new ToolCall({ tool: "Agent", asked: "Look around", result: null, refused: false }),
);
const answer = item("the-answer", 2, new AnswerText({ text: "Done." }));
// A subagent that reports after the main agent's answer.
const late = item(
  "a-late-call",
  3,
  new ToolCall({ tool: "Bash", asked: "ls", result: "", refused: false }),
  new ItemSubagent({ id: SessionItemId.make("the-agent"), parent: null }),
);

describe("what the session view shows", () => {
  it("shows a Turn as soon as it has started, before its Harness reported anything", () => {
    const shown = shownSession({ newestChange: 1, items: [message], turns: [turn(false)] }, []);

    expect(shown.map((entry) => [entry._tag, entry.id])).toEqual([
      ["Message", "the-message"],
      ["Turn", turnId],
    ]);
  });

  it("keeps the main agent's answer below the line when a subagent's work comes after it", () => {
    const [, shownTurn] = shownSession(
      { newestChange: 4, items: [message, agent, answer, late], turns: [turn(true)] },
      [],
    );

    expect(shownTurn?._tag === "Turn" ? shownTurn.answer.map((entry) => entry.id) : []).toEqual([
      "the-answer",
    ]);
    expect(
      shownTurn?._tag === "Turn"
        ? shownTurn.work.map((row) => [row.item.id, row.subagent.map((inner) => inner.item.id)])
        : [],
    ).toEqual([["the-agent", ["a-late-call"]]]);
  });
});
