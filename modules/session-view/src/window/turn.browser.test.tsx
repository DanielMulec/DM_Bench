/**
 * The end of a Turn as it is drawn, in real Chromium: a Turn that failed for a reason the
 * interface has no notice for, one whose notice has no Harness to word it, and the fold of a
 * Turn's work, which a Turn that did no work has none of.
 */
import {
  AnswerText,
  HarnessDescription,
  NotSignedIn,
  SessionItem,
  SessionItemId,
  Thinking,
  Turn,
  TurnConversation,
  TurnEnd,
  TurnId,
} from "@dm-bench/core/shapes";
import type { StopReason } from "@dm-bench/core/shapes";
import { text } from "@dm-bench/core/texts";
import { DateTime } from "effect";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { duration } from "./duration.ts";
import { TurnView } from "./turn.tsx";

let root: Root | undefined;

afterEach(() => {
  root?.unmount();
  document.body.replaceChildren();
});

const harness = new HarnessDescription({
  name: "Some Harness",
  installCommand: "install-some-harness",
  signInCommand: "some-harness sign-in",
  conversationRetentionSetting: "keepDays",
});

// A Turn that failed, with the Harness's words, and what stopped it.
const failedTurn = (words: string | null, stopReason: StopReason | null) =>
  new Turn({
    id: TurnId.make("a-turn"),
    conversation: new TurnConversation({
      id: "a-conversation",
      harness: "a-harness",
      conversationId: null,
    }),
    startedAt: DateTime.makeUnsafe(0),
    end: new TurnEnd({
      at: DateTime.makeUnsafe(1000),
      reason: "failed",
      message: words,
      stopReason,
    }),
    usage: null,
  });

// A Session Item of the Turn, at its place.
const itemOf = (id: string, position: number, content: SessionItem["content"]) =>
  new SessionItem({
    id: SessionItemId.make(id),
    rawId: null,
    turnId: TurnId.make("a-turn"),
    closing: "completed",
    position,
    subagent: null,
    content,
  });

const draw = (
  turn: Turn,
  described: HarnessDescription | null,
  {
    work = [],
    answer = [],
  }: {
    readonly work?: ReadonlyArray<SessionItem>;
    readonly answer?: ReadonlyArray<SessionItem>;
  } = {},
) => {
  const container = document.createElement("div");
  document.body.replaceChildren(container);
  root = createRoot(container);
  root.render(
    <TurnView
      shown={{
        _tag: "Turn",
        id: turn.id,
        turn,
        work: work.map((item) => ({ key: item.id, item, subagent: [], permission: null })),
        kept: [],
        answer,
        openedBy: null,
      }}
      harness={described}
      actions={{ startSession: () => {}, starting: false }}
      onShowChanges={() => {}}
    />,
  );
  return container;
};

// The paragraphs of the Turn's end, as drawn.
const endOf = (container: HTMLElement) =>
  [...container.querySelectorAll("[data-turn-end] p")].map((part) => part.textContent);

describe("the end of a Turn that failed", () => {
  it("says that the Turn failed, with the Harness's own words, when no known reason stopped it", async () => {
    const container = draw(failedTurn("Something broke.", null), harness);

    await expect
      .poll(() => endOf(container))
      .toEqual([text("session.turn.failed"), "Something broke."]);
    expect(container.querySelector("[data-stop-reason]")).toBeNull();
  });

  it("says that the Harness gave no reason when it gave no words", async () => {
    const container = draw(failedTurn(null, null), harness);

    await expect.poll(() => endOf(container)).toEqual([text("session.turn.failedWithoutWords")]);
  });

  it("says that the Turn failed, with the Harness's own words, when no Harness describes the way out", async () => {
    const container = draw(failedTurn("Not signed in.", new NotSignedIn({})), null);

    await expect
      .poll(() => endOf(container))
      .toEqual([text("session.turn.failed"), "Not signed in."]);
    expect(container.querySelector("[data-stop-reason]")).toBeNull();
  });
});

// A Turn that completed after three seconds.
const completedTurn = new Turn({
  id: TurnId.make("a-turn"),
  conversation: new TurnConversation({
    id: "a-conversation",
    harness: "a-harness",
    conversationId: null,
  }),
  startedAt: DateTime.makeUnsafe(0),
  end: new TurnEnd({
    at: DateTime.makeUnsafe(3000),
    reason: "completed",
    message: null,
    stopReason: null,
  }),
  usage: null,
});

const workedLineOf = (container: HTMLElement) =>
  [...container.querySelectorAll("button")].find((button) =>
    button.textContent.startsWith(text("session.workedFor", { duration: "" }).trim()),
  );

describe("the fold of a Turn's work", () => {
  it("is not drawn for a Turn that did no work, whose answer shows alone", async () => {
    const container = draw(completedTurn, harness, {
      answer: [itemOf("an-answer", 1, new AnswerText({ text: "Hello there." }))],
    });

    await expect.poll(() => container.textContent).toContain("Hello there.");
    expect(workedLineOf(container)).toBeUndefined();
  });

  it("is drawn for a Turn that did work, behind the line that says how long it worked", async () => {
    const container = draw(completedTurn, harness, {
      work: [itemOf("a-thought", 1, new Thinking({ text: "Let me see." }))],
      answer: [itemOf("an-answer", 2, new AnswerText({ text: "Hello there." }))],
    });

    await expect
      .poll(() => workedLineOf(container)?.textContent)
      .toBe(text("session.workedFor", { duration: duration(3000) }));
  });
});
