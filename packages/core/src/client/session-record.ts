/**
 * A Session Record as a Client holds it: the whole Session as the Host sent it, with every
 * later saved change applied in the order of its number. A change whose number is not the
 * next one means something was missed, and the Session is opened afresh; so it is when the
 * connection to the Host was lost, once the connection is back.
 */
import { Duration, Schedule, Stream } from "effect";

import type { SessionChange, SessionItem, SessionUpdate, Turn } from "../shapes.ts";

export interface HeldRecord {
  /** The number of the newest change applied. */
  readonly newestChange: number;
  /** The Session Items in their order. */
  readonly items: ReadonlyArray<SessionItem>;
  readonly turns: ReadonlyArray<Turn>;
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

/** The record with a change applied, or nothing when the change is not the next one. */
export const applyChange = (held: HeldRecord, change: SessionChange): HeldRecord | undefined =>
  change.number === held.newestChange + 1
    ? {
        newestChange: change.number,
        items: replacedById(held.items, change.items).toSorted((a, b) => a.position - b.position),
        turns: replacedById(held.turns, change.turns),
      }
    : undefined;

type Step = { readonly _tag: "Held"; readonly held: HeldRecord } | { readonly _tag: "Missed" };

const missed: Step = { _tag: "Missed" };

/** How often a Client tries to open a Session again while its connection is lost. */
export const reopenInterval = Duration.millis(250);

// The connection's own failure: the Host could not be reached, or the connection was lost.
// A defect of the protocol, such as an answer that cannot be read, is no such failure.
const isConnectionLost = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  "_tag" in error &&
  error._tag === "RpcClientError" &&
  "reason" in error &&
  typeof error.reason === "object" &&
  error.reason !== null &&
  "_tag" in error.reason &&
  typeof error.reason._tag === "string" &&
  error.reason._tag.startsWith("Socket");

/**
 * Follows a Session through `open`, which opens it on the Host: the record after the whole
 * Session and after each change. When a change is missed, the Session is opened afresh, and
 * so it is after the connection was lost, as soon as it is back; meanwhile the record stays
 * as it was.
 */
export const followSession = <E, R>(
  open: Stream.Stream<SessionUpdate, E, R>,
): Stream.Stream<HeldRecord, E, R> =>
  appliedInOrder(open).pipe(
    Stream.retry(
      Schedule.spaced(reopenInterval).pipe(Schedule.while(({ input }) => isConnectionLost(input))),
    ),
  );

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
