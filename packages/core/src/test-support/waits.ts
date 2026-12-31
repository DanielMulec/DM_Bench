import { assert } from "@effect/vitest";
import { Effect, Option, Stream } from "effect";
import type { Duration } from "effect";
import { TestClock } from "effect/testing";
import { stderr } from "node:process";
import { expect } from "vite-plus/test";

import type { HostClient } from "../client/connection.ts";
import type { SessionId, Turn, WholeSession } from "../shapes.ts";

export const wholeOf = (client: HostClient, sessionId: SessionId) =>
  client.OpenSession({ sessionId }).pipe(
    Stream.runHead,
    Effect.map(Option.getOrThrow),
    Effect.map((update) => (update._tag === "WholeSession" ? update : assert.fail(update._tag))),
  );

const turnTold = ({ end, stopping }: Turn, at: number) => {
  const words = end?.message ?? null;
  const state = end === null ? `runs${stopping ? ", being stopped" : ""}` : `ended ${end.reason}`;
  return `Turn ${at + 1}: ${state}${words === null ? "" : ` (${words})`}`;
};

const sessionTold = ({ items, queue, turns }: WholeSession): string => {
  const open = items.filter(({ closing }) => closing === null);
  return [
    ...(turns.length === 0 ? ["no Turn"] : turns.map(turnTold)),
    ...open.map(({ content, id }) => `open ${content._tag} ${id}`),
    `Session Items: ${items.length}, open: ${open.length}`,
    `Queued Messages: ${queue.messages.length}${queue.held ? ", held" : ""}`,
  ].join("\n");
};

const everySessionTold = Effect.fnUntraced(function* (client: HostClient) {
  const list = Option.getOrThrow(yield* client.OpenList().pipe(Stream.runHead));
  const rows = list._tag === "WholeList" ? list.projects.flatMap(({ sessions }) => sessions) : [];
  const told = yield* Effect.forEach(rows, ({ id }) =>
    Effect.map(wholeOf(client, id), (whole) => `Session ${id}\n${sessionTold(whole)}`),
  );
  return told.length === 0 ? "no Session" : told.join("\n");
});

const lastTold = <E>(told: Effect.Effect<string, E>) =>
  told.pipe(
    Effect.timeout("2 seconds"),
    TestClock.withLive,
    Effect.catchCause(() => Effect.succeed("nothing, as the Host did not say")),
  );

interface Wait<Seen, E, R, ToldE> {
  /** What is awaited, as the failure names it. */
  readonly awaited: string;
  readonly look: Effect.Effect<Seen, E, R>;
  readonly holds: (seen: Seen) => boolean;
  /** What is done before each further look. */
  readonly between?: Effect.Effect<unknown, E, R>;
  readonly looks?: number;
  /** The state the failure shows, from what the last look saw. */
  readonly told: (last: Seen | undefined) => Effect.Effect<string, ToldE>;
  /** Where the words go once the test's own time ran out; to the standard error when not named. */
  readonly tell?: (words: string) => void;
}

const tellOfTheTest = (name: string | undefined) => (words: string) => {
  stderr.write(`${name ?? "A wait outside a test"}\n${words}\n`);
};

/**
 * Looks until what it sees holds. After the last look it fails with what it awaited and the state
 * it last saw; where the test's own time runs out first, it tells them as it is interrupted.
 */
export const untilHolds = <Seen, E, R, ToldE>({
  awaited,
  between = Effect.void,
  holds,
  look,
  looks = 1000,
  tell = tellOfTheTest(expect.getState().currentTestName),
  told,
}: Wait<Seen, E, R, ToldE>): Effect.Effect<Seen, E, R> =>
  Effect.suspend(() => {
    let last: Seen | undefined;
    const unmet = Effect.map(
      Effect.suspend(() => lastTold(told(last))),
      (state) => `This did not come: ${awaited.replaceAll(/\s+/gu, " ")}\nLast seen:\n${state}`,
    );
    return Effect.gen(function* () {
      for (let looked = 1; ; looked += 1) {
        const seen = yield* look;
        last = seen;
        if (holds(seen)) {
          return seen;
        }
        if (looked >= looks) {
          return assert.fail(yield* unmet);
        }
        yield* between;
      }
    }).pipe(Effect.onInterrupt(() => Effect.map(unmet, tell)));
  });

/** The Session once it holds; the failure names `awaited`, or `holds` as it is written. */
export const untilWhole = (
  client: HostClient,
  sessionId: SessionId,
  holds: (whole: WholeSession) => boolean,
  awaited = String(holds),
  between: Effect.Effect<unknown> = Effect.void,
) =>
  untilHolds({
    awaited,
    between,
    look: wholeOf(client, sessionId),
    holds,
    told: (last) =>
      Effect.succeed(last === undefined ? "nothing of the Session" : sessionTold(last)),
  });

export const untilEnded = (client: HostClient, sessionId: SessionId, turns: number) =>
  untilWhole(
    client,
    sessionId,
    (whole) => whole.turns.length === turns && whole.turns.every((turn) => turn.end !== null),
    `${turns} ended Turns in the Session`,
  );

export const untilTurns = (client: HostClient, sessionId: SessionId, turns: number) =>
  Effect.asVoid(
    untilWhole(
      client,
      sessionId,
      (whole) => whole.turns.length === turns,
      `${turns} Turns in the Session`,
    ),
  );

/** Asks the Host until it is `done`; the failure names `awaited`, or `done` as it is written. */
export const untilSeen = (
  client: HostClient,
  done: () => boolean,
  awaited = String(done),
  looks = 1000,
) =>
  Effect.asVoid(
    untilHolds({
      awaited,
      look: Effect.sync(done),
      holds: (isDone) => isDone,
      between: client.DescribeHost(),
      looks,
      told: () => everySessionTold(client),
    }),
  );

/** As `untilSeen`, moving the clock `by` before each question, with the Host's work done at each. */
export const untilDoneOnTheClock = (
  client: HostClient,
  done: () => boolean,
  by: Duration.Input = "100 millis",
  awaited = String(done),
) =>
  Effect.asVoid(
    untilHolds({
      awaited,
      look: Effect.sync(done),
      holds: (isDone) => isDone,
      between: Effect.andThen(TestClock.adjust(by), client.DescribeHost()),
      told: () => everySessionTold(client),
    }),
  );

/** Lets the other fibers run until it is `done`, where no Host serves a Client. */
export const until = (
  done: () => boolean,
  awaited = String(done),
  between: Effect.Effect<unknown> = Effect.yieldNow,
) =>
  Effect.asVoid(
    untilHolds({
      awaited,
      look: Effect.sync(done),
      holds: (isDone) => isDone,
      between,
      looks: 10_000,
      told: () => Effect.succeed("nothing, as no Host was asked"),
    }),
  );
