import type { QueuedMessageId } from "@dm-bench/core/shapes";
import { Effect } from "effect";
import { Atom, AtomRegistry } from "effect/reactivity";

import type { QueueNotice } from "./queue-outcomes.ts";

/** What is under way on the whole held queue, during which nothing else begins on the whole of it. */
export type QueueWideAction = "clearAll" | "resume";

/** One action on the queue; `free` gives up its claim before it is done. */
type Act<A, E, R> = (
  registry: AtomRegistry.AtomRegistry,
  free: Effect.Effect<void>,
) => Effect.Effect<A, E, R>;

/**
 * What the actions on a Session's queue have claimed: each message for one action at a time, and the
 * whole queue for one more. One that finds its claim taken does nothing.
 */
export const makeQueueClaims = () => {
  const notice = Atom.keepAlive(Atom.make<QueueNotice | undefined>(undefined));
  const busy = Atom.keepAlive(
    Atom.make<ReadonlyMap<QueuedMessageId, symbol>>(new Map<QueuedMessageId, symbol>()),
  );
  const wide = Atom.keepAlive(
    Atom.make<{ readonly action: QueueWideAction } | undefined>(undefined),
  );

  const freeIfClaimedBy = (registry: AtomRegistry.AtomRegistry, action: symbol) =>
    Effect.sync(() => {
      const claimed = [...registry.get(busy)];
      const others = claimed.filter(([, by]) => by !== action);
      if (others.length < claimed.length) {
        registry.set(busy, new Map(others));
      }
    });

  const onceAtATimeOnEach = <A, E, R>(ids: ReadonlyArray<QueuedMessageId>, act: Act<A, E, R>) =>
    Effect.gen(function* () {
      const registry = yield* AtomRegistry.AtomRegistry;
      const claimed = registry.get(busy);
      if (ids.some((id) => claimed.has(id))) {
        return undefined;
      }
      const action = Symbol("action");
      const free = freeIfClaimedBy(registry, action);
      registry.set(busy, new Map([...claimed, ...ids.map((id) => [id, action] as const)]));
      registry.set(notice, undefined);
      return yield* Effect.ensuring(act(registry, free), free);
    });

  const onceAtATime = <A, E, R>(id: QueuedMessageId, act: Act<A, E, R>) =>
    onceAtATimeOnEach([id], act);

  const onceAtATimeOnTheWhole = <A, E, R>(action: QueueWideAction, act: Act<A, E, R>) =>
    Effect.gen(function* () {
      const registry = yield* AtomRegistry.AtomRegistry;
      if (registry.get(wide) !== undefined) {
        return undefined;
      }
      const claim = { action };
      const free = Effect.sync(() => {
        if (registry.get(wide) === claim) {
          registry.set(wide, undefined);
        }
      });
      registry.set(wide, claim);
      registry.set(notice, undefined);
      return yield* Effect.ensuring(act(registry, free), free);
    });

  return { notice, busy, wide, onceAtATime, onceAtATimeOnEach, onceAtATimeOnTheWhole };
};

export type QueueClaims = ReturnType<typeof makeQueueClaims>;
