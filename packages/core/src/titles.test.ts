/**
 * A made title: a title call's answer, cleaned, through a title call that answers with a
 * given text. Time passes on the test clock only.
 */
import { assert, describe, it } from "@effect/vitest";
import { Effect, Fiber, Option } from "effect";
import { TestClock } from "effect/testing";

import { madeTitle } from "./titles.ts";

// The title made from a title call that answers `answer` every time, once every try is over.
const titleFrom = (answer: string) =>
  Effect.gen(function* () {
    const making = yield* Effect.forkChild(
      madeTitle(() => Effect.succeed(answer), "Explain how a lighthouse lens works."),
    );
    yield* TestClock.adjust("1 minute");
    return Option.getOrNull(yield* Fiber.join(making));
  });

describe("a made title", () => {
  it.effect(
    "takes off a leading Title: label in any case, with the whitespace after it, and one pair of outer quotes, the label inside the quotes or outside them",
    () =>
      Effect.gen(function* () {
        const answers = [
          "Title: Lighthouse lens optics",
          'Title: "Lighthouse lens optics"',
          "TITLE:Lighthouse lens optics",
          "  title:\t \u201cLighthouse lens optics\u201d  ",
          "Lighthouse lens optics",
          '"Title: Lighthouse lens optics"',
          // A label inside the title is part of it.
          "Lighthouse lens optics: Title: a guide",
        ];

        const titles: Array<string | null> = [];
        for (const answer of answers) {
          titles.push(yield* titleFrom(answer));
        }

        assert.deepStrictEqual(titles, [
          "Lighthouse lens optics",
          "Lighthouse lens optics",
          "Lighthouse lens optics",
          "Lighthouse lens optics",
          "Lighthouse lens optics",
          "Lighthouse lens optics",
          "Lighthouse lens optics: Title: a guide",
        ]);
      }),
  );

  it.effect(
    "takes off a leading label of up to three words before Title:, and keeps a title that only holds the word",
    () =>
      Effect.gen(function* () {
        const answers = [
          "Shell command title: Listing directory and git log",
          "Suggested Title: Listing directory and git log",
          "My short conversation title : Listing directory and git log",
          '"Shell command title: Listing directory and git log"',
          // Four words before the label are a title of their own words.
          "One two three four title: Listing directory",
          "Subtitle: Listing directory",
          "Title fights in boxing",
        ];

        const titles: Array<string | null> = [];
        for (const answer of answers) {
          titles.push(yield* titleFrom(answer));
        }

        assert.deepStrictEqual(titles, [
          "Listing directory and git log",
          "Listing directory and git log",
          "Listing directory and git log",
          "Listing directory and git log",
          "One two three four title: Listing directory",
          "Subtitle: Listing directory",
          "Title fights in boxing",
        ]);
      }),
  );

  it.effect("makes no title from an answer that is only the label", () =>
    Effect.gen(function* () {
      assert.isNull(yield* titleFrom("Title:"));
      assert.isNull(yield* titleFrom('  title:  ""  '));
      assert.isNull(yield* titleFrom("Shell command title:"));
    }),
  );
});
