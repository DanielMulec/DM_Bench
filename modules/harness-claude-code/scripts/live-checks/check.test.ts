import { TurnEnd, TurnUsage } from "@dm-bench/core/shapes";
import type { TurnEndReason } from "@dm-bench/core/shapes";
import { assert, describe, it } from "@effect/vitest";
import { DateTime } from "effect";

import { ranOnTheCheapestModel, turnProcessChecks } from "./check.ts";

const turn = (reason: TurnEndReason, models: ReadonlyArray<string> | null) => ({
  end: new TurnEnd({ at: DateTime.makeUnsafe(0), reason, message: null }),
  usage:
    models === null
      ? null
      : new TurnUsage({
          inputTokens: 1,
          outputTokens: 1,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          models,
          otherTokens: null,
        }),
});

const haiku = "claude-haiku-5-5";

describe("the check that a live journey ran on the cheapest Model", () => {
  it("asks each completed Turn for a usage that names it", () => {
    assert.isTrue(ranOnTheCheapestModel([turn("completed", [haiku]), turn("completed", [haiku])]));
    assert.isFalse(ranOnTheCheapestModel([turn("completed", [haiku]), turn("completed", null)]));
    assert.isFalse(ranOnTheCheapestModel([turn("completed", [haiku]), turn("completed", [])]));
    assert.isFalse(ranOnTheCheapestModel([]));
  });

  it("lets a stopped Turn have no usage, and no Turn one that names another Model", () => {
    const completed = turn("completed", [haiku]);

    assert.isTrue(ranOnTheCheapestModel([turn("interrupted", null), completed]));
    assert.isFalse(ranOnTheCheapestModel([turn("interrupted", ["claude-opus-5-6"]), completed]));
    assert.isFalse(ranOnTheCheapestModel([turn("completed", [haiku, "claude-opus-5-6"])]));
  });
});

describe("the check of which process answered the second of two Turns", () => {
  const first = {
    pid: 501,
    startedAt: "Thu Dec 31 05:00:00 2026",
    command: "/opt/claude --permission-mode=default",
  };
  const answeredBy = (second: typeof first, expected: "another" | "same") =>
    turnProcessChecks(
      [first],
      { runningDuringTurn: [second], leftAfterStop: [] },
      expected,
    )[0]?.[1];

  it("takes a later process that was given the first one's id for another", () => {
    const later = { ...first, startedAt: "Thu Dec 31 05:09:00 2026" };

    assert.isTrue(answeredBy(later, "another"));
    assert.isFalse(answeredBy(later, "same"));
  });

  it("takes the first one for the same", () => {
    assert.isTrue(answeredBy(first, "same"));
    assert.isFalse(answeredBy(first, "another"));
  });
});
