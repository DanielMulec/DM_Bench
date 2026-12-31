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

const toldAfterwards = (client: HostClient) =>
  everySessionTold(client).pipe(
    Effect.timeout("2 seconds"),
    TestClock.withLive,
    Effect.catchCause(() => Effect.succeed("It did not answer.")),
  );

interface Wait<Seen, E, R> {
  readonly awaited: string;
  readonly look: Effect.Effect<Seen, E, R>;
  readonly holds: (seen: Seen) => boolean;
  readonly between?: Effect.Effect<unknown, E, R>;
  readonly looks?: number;
  /** How often `between` runs at most; after every look, the last one too, when not named. */
  readonly steps?: number;
  readonly told?: (last: Seen | undefined) => string;
  /** The Host whose Sessions the words show as they stand once the wait is over. */
  readonly askedAfterwards?: HostClient;
  /** Where the words go when the wait is interrupted; to the standard error when not named. */
  readonly tell?: (words: string) => void;
}

const tellOfTheTest = (name: string | undefined) => (words: string) => {
  stderr.write(`${name ?? "A wait outside a test"}\n${words}\n`);
};

export const untilHolds = <Seen, E, R>({
  askedAfterwards,
  awaited,
  between = Effect.void,
  holds,
  look,
  looks = 1000,
  steps = looks,
  tell = tellOfTheTest(expect.getState().currentTestName),
  told,
}: Wait<Seen, E, R>): Effect.Effect<Seen, E, R> =>
  Effect.suspend(() => {
    let last: Seen | undefined;
    const unmet = Effect.gen(function* () {
      const words = [`This did not come: ${awaited.replaceAll(/\s+/gu, " ")}`];
      if (told !== undefined) {
        words.push(`Last seen:\n${told(last)}`);
      }
      if (askedAfterwards !== undefined) {
        words.push(`The Host, asked after the wait:\n${yield* toldAfterwards(askedAfterwards)}`);
      }
      return words.join("\n");
    });
    return Effect.gen(function* () {
      for (let looked = 0; looked < looks; looked += 1) {
        const seen = yield* look;
        last = seen;
        if (holds(seen)) {
          return seen;
        }
        if (looked < steps) {
          yield* between;
        }
      }
      return assert.fail(yield* unmet);
    }).pipe(Effect.onInterrupt(() => Effect.map(unmet, tell)));
  });

/** The Session once it holds; the failure names `awaited`, or `holds` as it is written. */
export const untilWhole = (
  client: HostClient,
  sessionId: SessionId,
  holds: (whole: WholeSession) => boolean,
  awaited = String(holds),
  pace: Pick<Wait<WholeSession, never, never>, "between" | "looks"> = {},
) =>
  untilHolds({
    ...pace,
    awaited,
    look: wholeOf(client, sessionId),
    holds,
    told: (last) => (last === undefined ? "nothing of the Session" : sessionTold(last)),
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

const untilDone = <E, R>(
  done: () => boolean,
  steps: number,
  wait: Pick<Wait<boolean, E, R>, "askedAfterwards" | "awaited" | "between">,
) =>
  Effect.asVoid(
    untilHolds({
      ...wait,
      look: Effect.sync(done),
      holds: (isDone) => isDone,
      looks: steps + 1,
      steps,
    }),
  );

export const untilSeen = (
  client: HostClient,
  done: () => boolean,
  awaited = String(done),
  steps = 1000,
) => untilDone(done, steps, { awaited, between: client.DescribeHost(), askedAfterwards: client });

export const untilDoneOnTheClock = (
  client: HostClient,
  done: () => boolean,
  by: Duration.Input = "100 millis",
  awaited = String(done),
) =>
  untilDone(done, 1000, {
    awaited,
    between: Effect.andThen(TestClock.adjust(by), client.DescribeHost()),
    askedAfterwards: client,
  });

export const until = (
  done: () => boolean,
  awaited = String(done),
  between: Effect.Effect<unknown> = Effect.yieldNow,
  steps = 10_000,
) => untilDone(done, steps, { awaited, between });
