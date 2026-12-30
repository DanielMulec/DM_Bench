import { Stream } from "effect";

import type { SessionChange, SessionItem, SessionQueue, SessionUpdate, Turn } from "../shapes.ts";
import { whileConnectionLost } from "./connection.ts";

/**
 * A Session Record as a Client holds it: the whole Session as the Host sent it, with every
 * later saved change applied in the order of its number.
 */
export interface HeldRecord {
  readonly newestChange: number;
  /** The Session Items in their order. */
  readonly items: ReadonlyArray<SessionItem>;
  readonly turns: ReadonlyArray<Turn>;
  readonly queue: SessionQueue;
}

const replacedById = <A extends { readonly id: string }>(
  held: ReadonlyArray<A>,
  changed: ReadonlyArray<A>,
): Array<A> => {
  const byId = new Map(held.map((entry) => [entry.id, entry]));
  for (const entry of changed) {
    byId.set(entry.id, entry);
  }
  return [...byId.values()];
};

const applyChange = (held: HeldRecord, change: SessionChange): HeldRecord | undefined =>
  change.number === held.newestChange + 1
    ? {
        newestChange: change.number,
        items: replacedById(held.items, change.items).toSorted((a, b) => a.position - b.position),
        turns: replacedById(held.turns, change.turns),
        queue: change.queue ?? held.queue,
      }
    : undefined;

type Step = { readonly _tag: "Held"; readonly held: HeldRecord } | { readonly _tag: "Missed" };

const missed: Step = { _tag: "Missed" };

/**
 * Follows a Session through `open`, which opens it on the Host. A missed change opens it
 * afresh, and so does a lost connection as soon as it is back; meanwhile the record stays.
 */
export const followSession = <E, R>(
  open: Stream.Stream<SessionUpdate, E, R>,
): Stream.Stream<HeldRecord, E, R> => appliedInOrder(open).pipe(Stream.retry(whileConnectionLost));

const appliedInOrder = <E, R>(
  open: Stream.Stream<SessionUpdate, E, R>,
): Stream.Stream<HeldRecord, E, R> =>
  open.pipe(
    Stream.mapAccum(
      (): HeldRecord | undefined => undefined,
      (held, update): readonly [HeldRecord | undefined, ReadonlyArray<Step>] => {
        const next =
          update._tag === "WholeSession"
            ? {
                newestChange: update.session.newestChange,
                items: update.items,
                turns: update.turns,
                queue: update.queue,
              }
            : held === undefined
              ? undefined
              : applyChange(held, update);
        return next === undefined ? [held, [missed]] : [next, [{ _tag: "Held", held: next }]];
      },
    ),
    Stream.takeUntil((step) => step._tag === "Missed"),
    Stream.flatMap((step) =>
      step._tag === "Held" ? Stream.succeed(step.held) : Stream.suspend(() => appliedInOrder(open)),
    ),
  );
