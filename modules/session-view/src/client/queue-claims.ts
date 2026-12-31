import type { QueuedMessageId } from "@dm-bench/core/shapes";
import { Effect } from "effect";
import { Atom, AtomRegistry } from "effect/reactivity";

import type { QueueNotice } from "./queue-outcomes.ts";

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
  const wholeIsBusy = Atom.keepAlive(Atom.make(false));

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

  const onceAtATimeOnTheWhole = <A, E, R>(
    act: (registry: AtomRegistry.AtomRegistry) => Effect.Effect<A, E, R>,
  ) =>
    Effect.gen(function* () {
      const registry = yield* AtomRegistry.AtomRegistry;
      if (registry.get(wholeIsBusy)) {
        return undefined;
      }
      registry.set(wholeIsBusy, true);
      registry.set(notice, undefined);
      return yield* Effect.ensuring(
        act(registry),
        Effect.sync(() => registry.set(wholeIsBusy, false)),
      );
    });

  return { notice, busy, wholeIsBusy, onceAtATime, onceAtATimeOnEach, onceAtATimeOnTheWhole };
};

export type QueueClaims = ReturnType<typeof makeQueueClaims>;
