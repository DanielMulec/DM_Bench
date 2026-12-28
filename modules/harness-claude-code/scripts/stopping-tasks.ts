import type { HostClient } from "@dm-bench/core/client";
import type { SessionId, SessionUpdate } from "@dm-bench/core/shapes";
import { Clock, Data, Duration, Effect, Option, Queue } from "effect";

import { heldOf } from "./held.ts";

class TooFewTasksToStopOneThenTheOthers extends Data.TaggedError(
  "TooFewTasksToStopOneThenTheOthers",
)<{ readonly tasksOpen: number }> {}

// How long the journey gives Claude Code, after a task's stop, to start a Turn of its own for
// the task's notice, as it did within 14 milliseconds of a task's end (#71), and to end its
// process after the wait for one (#63).
const noticeTurnWithin = Duration.seconds(12);

const followingTasks = (received: Queue.Queue<SessionUpdate>, updates: Array<SessionUpdate>) => {
  const tasksOpen = () =>
    [...heldOf(updates).items.values()].filter(
      (item) => item.content._tag === "BackgroundTask" && item.closing === null,
    );
  const turnsEnded = () => [...heldOf(updates).turns.values()].every((turn) => turn.end !== null);
  const takeUntil = (done: () => boolean) =>
    Effect.gen(function* () {
      while (!done()) {
        updates.push(yield* Queue.take(received));
      }
    }).pipe(Effect.timeout("3 minutes"));
  const takeFor = Effect.fnUntraced(function* (within: Duration.Duration) {
    const until = (yield* Clock.currentTimeMillis) + Duration.toMillis(within);
    for (
      let now = yield* Clock.currentTimeMillis;
      now < until;
      now = yield* Clock.currentTimeMillis
    ) {
      const next = yield* Queue.take(received).pipe(Effect.timeoutOption(until - now));
      if (Option.isSome(next)) {
        updates.push(next.value);
      }
    }
  });
  return { tasksOpen, turnsEnded, takeUntil, takeFor };
};

export const stopEachTaskInTurn = Effect.fnUntraced(function* (
  client: HostClient,
  sessionId: SessionId,
  received: Queue.Queue<SessionUpdate>,
  updates: Array<SessionUpdate>,
) {
  const { takeFor, takeUntil, tasksOpen, turnsEnded } = followingTasks(received, updates);
  for (let next = tasksOpen()[0]; next !== undefined; next = tasksOpen()[0]) {
    const stopped = next.id;
    yield* client.StopBackgroundTask({ sessionId, itemId: stopped });
    yield* takeUntil(() => !tasksOpen().some((task) => task.id === stopped));
    yield* takeFor(tasksOpen().length === 0 ? noticeTurnWithin : Duration.seconds(3));
    yield* takeUntil(turnsEnded);
  }
});

export const stopTheFirstTaskThenTheOthersWithStopAll = Effect.fnUntraced(function* (
  client: HostClient,
  sessionId: SessionId,
  received: Queue.Queue<SessionUpdate>,
  updates: Array<SessionUpdate>,
) {
  const { takeFor, takeUntil, tasksOpen, turnsEnded } = followingTasks(received, updates);
  const [first, ...others] = tasksOpen();
  if (first === undefined || others.length === 0) {
    return yield* new TooFewTasksToStopOneThenTheOthers({ tasksOpen: tasksOpen().length });
  }
  yield* client.StopBackgroundTask({ sessionId, itemId: first.id });
  yield* takeUntil(() => !tasksOpen().some((task) => task.id === first.id));
  if (tasksOpen().length !== others.length) {
    return yield* new TooFewTasksToStopOneThenTheOthers({ tasksOpen: tasksOpen().length });
  }
  yield* takeFor(Duration.seconds(3));
  yield* takeUntil(turnsEnded);
  yield* client.StopAllBackgroundTasks({ sessionId });
  yield* takeUntil(() => tasksOpen().length === 0);
  yield* takeFor(noticeTurnWithin);
  yield* takeUntil(turnsEnded);
});
