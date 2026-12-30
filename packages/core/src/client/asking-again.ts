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

import { Asker, isConnectionLost } from "./connection.ts";
import type { HostLink } from "./connection.ts";

const answerWait = Duration.seconds(30);
const timesSentAtMost = 3;

/** The request was never put on the connection, so the Host does not have it. */
export class NeverSent extends Data.TaggedError("NeverSent") {}

/** The request went out, and no answer tells whether the Host has it. */
export class Unanswered extends Data.TaggedError("Unanswered") {}

const isRpcClientError = (error: unknown): boolean =>
  typeof error === "object" && error !== null && "_tag" in error && error._tag === "RpcClientError";

const isAnswer = <A, E>(exit: Exit.Exit<A, E>): exit is Exit.Exit<A, HostRefusal<E>> => {
  if (Exit.isSuccess(exit)) {
    return true;
  }
  const failure = Cause.findErrorOption(exit.cause);
  return failure._tag === "Some" && !isRpcClientError(failure.value);
};

const endedByLoss = <A, E>(exit: Exit.Exit<A, E>): boolean => {
  const failure = Exit.isFailure(exit) ? Cause.findErrorOption(exit.cause) : undefined;
  return failure?._tag === "Some" && isConnectionLost(failure.value);
};

type HostRefusal<E> = Exclude<E, { readonly _tag: "RpcClientError" }>;

interface Request<A, E> extends Pick<HostLink, "connectionOpen"> {
  readonly ask: Effect.Effect<A, E>;
}

const untilConnection = (
  is: "open" | "lost",
  { connectionOpen }: Pick<HostLink, "connectionOpen">,
) =>
  SubscriptionRef.changes(connectionOpen).pipe(
    Stream.filter((open) => open === (is === "open")),
    Stream.runHead,
  );

const askedUntilItWentOut = Effect.fnUntraced(function* <A, E>(
  { ask, ...link }: Request<A, E>,
  wentOut: () => void,
) {
  for (;;) {
    yield* untilConnection("open", link);
    const out = yield* Deferred.make<void>();
    const asking = yield* ask.pipe(
      Effect.provideService(Asker, {
        callsBack: false,
        wentOut: () => {
          wentOut();
          Deferred.doneUnsafe(out, Effect.void);
        },
      }),
      Effect.forkScoped({ startImmediately: true }),
    );
    const failedBefore = yield* Effect.raceFirst(
      Effect.as(Deferred.await(out), undefined),
      Fiber.await(asking),
    ).pipe(Effect.onInterrupt(() => Fiber.interrupt(asking)));
    if (failedBefore === undefined || Deferred.isDoneUnsafe(out)) {
      return asking;
    }
    if (!endedByLoss(failedBefore)) {
      return yield* new NeverSent();
    }
  }
});

const unansweredAfter = (wait: Fiber.Fiber<void>) =>
  Effect.andThen(Fiber.await(wait), Effect.fail(new Unanswered()));

const answerUnlessLost = Effect.fnUntraced(function* <A, E>(
  asking: Fiber.Fiber<A, E>,
  wait: Fiber.Fiber<void>,
  link: Pick<HostLink, "connectionOpen">,
) {
  const exit = yield* Effect.raceFirst(
    Fiber.await(asking),
    Effect.as(Fiber.await(wait), undefined),
  );
  if (exit === undefined) {
    return yield* new Unanswered();
  }
  if (isAnswer(exit)) {
    return exit;
  }
  return endedByLoss(exit)
    ? undefined
    : yield* Effect.raceFirst(
        Effect.as(untilConnection("lost", link), undefined),
        unansweredAfter(wait),
      );
});

/**
 * Waits 30 s for the Host's answer, and anew for each of two times at most that the request goes
 * out again after a lost connection. The request names its own id, one and the same each time.
 */
export const askAgainOnceBack = <A, E>({
  onWaitOver = Effect.void,
  ...request
}: Request<A, E> & {
  /** Run once a wait is over for a request that went out, also while it waits to go out again. */
  readonly onWaitOver?: Effect.Effect<void>;
}): Effect.Effect<A, HostRefusal<E> | NeverSent | Unanswered> =>
  Effect.gen(function* () {
    let timesSent = 0;
    const wentOut = askedUntilItWentOut(request, () => {
      timesSent += 1;
    });
    const waitFromNow = Effect.sleep(answerWait).pipe(
      Effect.andThen(Effect.suspend(() => (timesSent === 0 ? Effect.void : onWaitOver))),
      Effect.forkScoped({ startImmediately: true }),
    );

    let wait = yield* waitFromNow;
    const first = yield* Effect.forkScoped(wentOut, { startImmediately: true });
    yield* Effect.raceFirst(Fiber.await(first), Fiber.await(wait));
    yield* Fiber.interrupt(first);
    const firstAsked = yield* Fiber.await(first);
    if (timesSent === 0) {
      return yield* new NeverSent();
    }
    if (Exit.isFailure(firstAsked)) {
      return yield* unansweredAfter(wait);
    }
    let asking = firstAsked.value;
    for (;;) {
      const answer = yield* answerUnlessLost(asking, wait, request);
      if (answer !== undefined) {
        return yield* answer;
      }
      if (timesSent === timesSentAtMost) {
        return yield* new Unanswered();
      }
      const waiting = wait;
      asking = yield* Effect.catch(wentOut, () => unansweredAfter(waiting));
      yield* Fiber.interrupt(wait);
      wait = yield* waitFromNow;
    }
  }).pipe(Effect.scoped);
