import {
  Cause,
  Data,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  Stream,
  SubscriptionRef,
} from "effect";

import { isConnectionLost, WentOut } from "./connection.ts";
import type { HostLink } from "./connection.ts";

const answerWait = Duration.seconds(30);
const timesSentAtMost = 3;

/** The request was never put on the connection, so the Host does not have it. */
export class NeverSent extends Data.TaggedError("NeverSent") {}

/** The request went out, and no answer tells whether the Host has it. */
export class Unanswered extends Data.TaggedError("Unanswered") {}

const isUndelivered = (error: unknown): boolean =>
  typeof error === "object" && error !== null && "_tag" in error && error._tag === "RpcClientError";

const isAnswer = <A, E>(exit: Exit.Exit<A, E>): exit is Exit.Exit<A, HostRefusal<E>> => {
  if (Exit.isSuccess(exit)) {
    return true;
  }
  const failure = Cause.findErrorOption(exit.cause);
  return failure._tag === "Some" && !isUndelivered(failure.value);
};

const endedByLoss = <A, E>(exit: Exit.Exit<A, E>): boolean => {
  const failure = Exit.isFailure(exit) ? Cause.findErrorOption(exit.cause) : undefined;
  return failure?._tag === "Some" && isConnectionLost(failure.value);
};

type HostRefusal<E> = Exclude<E, { readonly _tag: "RpcClientError" }>;

/**
 * Asks the Host and waits 30 s for the answer. A request that a lost connection cut goes out again
 * once that is back, twice at most, with 30 s each time; none that went out is called back. The
 * request names its own id: one that its payload makes by default is another each time.
 */
export const askAgainOnceBack = <A, E>({
  ask,
  connectionOpen,
  onWaitOver = Effect.void,
}: Pick<HostLink, "connectionOpen"> & {
  readonly ask: Effect.Effect<A, E>;
  /** Run 30 s after the request went out, also while it waits to go out again. */
  readonly onWaitOver?: Effect.Effect<void>;
}): Effect.Effect<A, HostRefusal<E> | NeverSent | Unanswered> => {
  const untilOpen = SubscriptionRef.changes(connectionOpen).pipe(
    Stream.filter(Boolean),
    Stream.runHead,
  );

  const sent = Effect.gen(function* () {
    for (;;) {
      yield* untilOpen;
      const out = yield* Deferred.make<void>();
      const asking = yield* ask.pipe(
        Effect.provideService(WentOut, () => {
          Deferred.doneUnsafe(out, Effect.void);
        }),
        Effect.forkDetach({ startImmediately: true }),
      );
      const failedBefore = yield* Effect.raceFirst(
        Effect.as(Deferred.await(out), undefined),
        Fiber.await(asking),
      ).pipe(Effect.onInterrupt(() => Effect.forkDetach(Fiber.interrupt(asking))));
      if (failedBefore === undefined || Deferred.isDoneUnsafe(out)) {
        return asking;
      }
      if (!endedByLoss(failedBefore)) {
        return yield* new NeverSent();
      }
    }
  });

  return Effect.gen(function* () {
    let asking = yield* Effect.timeoutOrElse(sent, {
      duration: answerWait,
      orElse: () => Effect.fail(new NeverSent()),
    });
    for (let timesSent = 1; ; timesSent += 1) {
      const waitOver = yield* Effect.forkChild(
        Effect.andThen(Effect.sleep(answerWait), onWaitOver),
      );
      const exit = yield* Effect.raceFirst(
        Fiber.await(asking),
        Effect.as(Fiber.await(waitOver), undefined),
      );
      if (exit !== undefined && isAnswer(exit)) {
        return yield* exit;
      }
      if (exit === undefined || !endedByLoss(exit) || timesSent === timesSentAtMost) {
        return yield* new Unanswered();
      }
      asking = yield* Effect.mapError(sent, () => new Unanswered());
      yield* Fiber.interrupt(waitOver);
    }
  });
};
