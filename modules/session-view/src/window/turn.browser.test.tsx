/**
 * The end of a Turn as it is drawn, in real Chromium: a Turn that failed for a reason the
 * interface has no notice for, and one whose notice has no Harness to word it.
 */
import {
  HarnessDescription,
  NotSignedIn,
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

const draw = (turn: Turn, described: HarnessDescription | null) => {
  const container = document.createElement("div");
  document.body.replaceChildren(container);
  root = createRoot(container);
  root.render(
    <TurnView
      shown={{ _tag: "Turn", id: turn.id, turn, work: [], decisions: [], answer: [] }}
      harness={described}
      actions={{ startSession: () => {}, starting: false }}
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
