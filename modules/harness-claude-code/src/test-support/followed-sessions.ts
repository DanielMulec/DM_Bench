import type { HostClient } from "@dm-bench/core/client";
import type { SessionId, SessionItem, SessionUpdate, Turn } from "@dm-bench/core/shapes";
import { Effect, Queue, Stream } from "effect";
import { TestClock } from "effect/testing";

const numberOf = (update: SessionUpdate): number =>
  update._tag === "WholeSession" ? update.session.newestChange : update.number;

/** The number of the Session's newest change; -1 where the Host tells nothing of it. */
export const newestNumber = (client: HostClient, sessionId: SessionId) =>
  client.OpenSession({ sessionId }).pipe(
    Stream.runHead,
    Effect.map((head) => (head._tag === "Some" ? numberOf(head.value) : -1)),
  );

/** Follows the Session as a Client does; `upTo` gives every update up to the change of that number. */
export const follow = Effect.fnUntraced(function* (client: HostClient, sessionId: SessionId) {
  const received = yield* Queue.unbounded<SessionUpdate>();
  yield* client.OpenSession({ sessionId }).pipe(
    Stream.runForEach((update) => Queue.offer(received, update)),
    Effect.forkScoped,
  );
  const updates: Array<SessionUpdate> = [];
  const isAt = (number: number) => {
    const newest = updates.at(-1);
    return newest !== undefined && numberOf(newest) >= number;
  };
  const upTo = (number: number) =>
    Effect.gen(function* () {
      while (!isAt(number)) {
        updates.push(yield* Queue.take(received));
      }
      return [...updates];
    });
  return { upTo };
});

/** The Session Items as the updates so far tell them, by id, in the order they were first told. */
export const itemsIn = (updates: ReadonlyArray<SessionUpdate>) =>
  new Map(updates.flatMap((update) => update.items).map((item) => [item.id, item]));

export const turnsIn = (updates: ReadonlyArray<SessionUpdate>) =>
  new Map(updates.flatMap((update) => update.turns).map((turn) => [turn.id, turn]));

export const allEnded = (updates: ReadonlyArray<SessionUpdate>) => {
  const turns = [...turnsIn(updates).values()];
  return turns.length > 0 && turns.every((turn) => turn.end !== null);
};

/** What a Client that followed the Session holds of it. */
export interface Held {
  readonly items: ReadonlyArray<SessionItem>;
  readonly turns: ReadonlyArray<Turn>;
}

const heldOf = (updates: ReadonlyArray<SessionUpdate>): Held => ({
  items: [...itemsIn(updates).values()],
  turns: [...turnsIn(updates).values()],
});

/**
 * Follows the Session until what a Client holds of it is as `until` says, for at most a minute of
 * the clock: 600 steps of 100 milliseconds.
 */
export const playUntilHeld = Effect.fnUntraced(function* (
  client: HostClient,
  sessionId: SessionId,
  until: (held: Held) => boolean,
) {
  const follower = yield* follow(client, sessionId);
  const newest = Effect.flatMap(newestNumber(client, sessionId), follower.upTo);
  let received = yield* newest;
  for (let step = 0; !until(heldOf(received)); step += 1) {
    if (step > 600) {
      return yield* Effect.die(new Error("The Session did not come to the state awaited."));
    }
    yield* TestClock.adjust("100 millis");
    received = yield* newest;
  }
  return { ...heldOf(received), received };
}, Effect.scoped);
