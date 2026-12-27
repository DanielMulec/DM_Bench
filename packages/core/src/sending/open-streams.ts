import { Cause, Deferred, Duration, Effect, Exit, Fiber, Queue, Stream } from "effect";

import type { HarnessAdapter, HarnessReport, StreamInput, TurnStart } from "../harness-contract.ts";
import type { OptionPicks, SessionId, SessionItemId } from "../shapes.ts";
import type { StartedTurn } from "../turns.ts";

/**
 * How long the Host waits, when it stops, for its open streams and title calls to stop their
 * Harness, and a delete for the Session's stream, title call and name write to end.
 */
export const stopGrace = Duration.seconds(10);

/**
 * How long the Host's stop gives its open streams to end once it handed their Turns its stop,
 * out of `stopGrace`: a Harness Adapter ends a stopped Turn within a limited time of its own,
 * and the rest of `stopGrace` goes to closing what is left.
 */
export const turnsStopWithin = Duration.seconds(6);

const textSaveInterval = Duration.millis(400);

/** The Turn that runs on a Session's open stream, or ran on it last, as Sending holds it. */
interface StreamTurn {
  readonly started: StartedTurn;
  /** The Harness Requests already answered, whose closing the Harness has not reported yet. */
  readonly answered: Set<SessionItemId>;
  /** Whether the user's stop was handed to the Turn, after which it takes no answer. */
  stopping: boolean;
}

/**
 * Where a stream is in its life: open; to end once no Turn runs on it, held or not; or ended,
 * once the Harness Adapter's stream has, after which it takes nothing more.
 */
type StreamPhase = "open" | "ending" | "ended";

/**
 * A Session's stream, as Sending holds it from the moment the message of the Turn that opens it
 * is saved, apart from the fiber that runs it. Its Turn, whether it is held and its phase change
 * only under the permit of `taking`, apart from the end of its Turn.
 */
export interface StreamState {
  readonly inputs: Queue.Queue<StreamInput>;
  /** The picks of the Harness Options it was opened with, which every Turn on it runs with. */
  readonly picks: OptionPicks;
  /** The Turn that runs on it, or ran on it last. */
  turn: StreamTurn;
  /** Whether the Harness Adapter holds it open after a Turn's end. */
  held: boolean;
  phase: StreamPhase;
  /** Completed when it is to end while no Turn runs on it. */
  readonly endNow: Deferred.Deferred<void>;
}

/** A Session's open stream, with the fiber that runs it until it has ended. */
export interface OpenStream extends StreamState {
  readonly fiber: Fiber.Fiber<void>;
}

/** Whether a Turn runs on the stream: one that has not ended and that the Host did not cut. */
export const turnRuns = ({ turn }: StreamState): boolean =>
  !turn.started.ended() && !turn.started.cutByHost();

const isOver = (stream: StreamState): boolean =>
  stream.turn.started.cutByHost() ||
  (!turnRuns(stream) && (!stream.held || stream.phase !== "open"));

const samePicks = (a: OptionPicks, b: OptionPicks): boolean => {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
};

/**
 * Whether the stream takes the next Turn of its Session, with these picks: it is open and held,
 * no Turn runs on it, and it was opened with the same picks. Read under the permit of `taking`.
 */
export const takesNextTurn = (stream: StreamState, picks: OptionPicks): boolean =>
  stream.phase === "open" && stream.held && !turnRuns(stream) && samePicks(stream.picks, picks);

/**
 * Runs the stream: what the Harness Adapter reports is saved into the Turn that runs on it, and
 * what it reports while none runs is passed over. Text that streams is saved on a plain timer,
 * every 400 milliseconds in which it changed (ADR 0022). A change of whether the stream is held
 * is taken under `whileTaking`, so that no next Turn is handed over in between. The stream ends
 * once no Turn runs on it and it is not held or is ending, or the Host cut its Turn; the run
 * goes on until the Harness Adapter has stopped what it ran. Its phase then turns to ended
 * under `whileTaking`; a run interrupted until then saves what its Turn reported. When the
 * Turn on it has not ended, as when the Harness Adapter ended the stream before, or after it
 * was handed the next Turn, the Turn ends as `StartedTurn.afterTheHarness` says.
 *
 * Each Turn's first Snapshot is captured before its message reaches the Harness: the first
 * Turn's before the stream opens, a next Turn's before its start is handed over, and after the
 * second Snapshot of the Turn before it. A Turn's second Snapshot is captured once its end is
 * saved: `beside` the stream while the stream goes on, and in the run once the stream has
 * ended, which ends only once every Turn's second Snapshot is done.
 */
export const runStream = (
  stream: StreamState,
  adapter: HarnessAdapter,
  start: TurnStart,
  whileTaking: <A>(step: Effect.Effect<A>) => Effect.Effect<A>,
  beside: (capture: Effect.Effect<void>) => Effect.Effect<Fiber.Fiber<void>>,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const afters: Array<Fiber.Fiber<void>> = [];
    const afterTheLast = Effect.suspend(() => {
      const last = afters.at(-1);
      return last === undefined ? Effect.void : Effect.asVoid(Fiber.await(last));
    });
    const handedOver = Stream.fromQueue(stream.inputs).pipe(
      Stream.mapEffect((input): Effect.Effect<StreamInput> =>
        input._tag === "StartTurn"
          ? Effect.as(
              Effect.andThen(
                afterTheLast,
                Effect.suspend(() => stream.turn.started.captureBefore),
              ),
              input,
            )
          : Effect.succeed(input),
      ),
    );
    const afterIfItEnded = (ran: boolean) =>
      Effect.suspend(() =>
        ran && !turnRuns(stream) && !isOver(stream)
          ? Effect.flatMap(beside(stream.turn.started.captureAfter), (fiber) =>
              Effect.sync(() => {
                afters.push(fiber);
              }),
            )
          : Effect.void,
      );
    const take = (report: HarnessReport): Effect.Effect<void> => {
      if (report._tag === "StreamHeld") {
        return whileTaking(
          Effect.sync(() => {
            stream.held = report.held;
          }),
        );
      }
      return turnRuns(stream)
        ? Effect.andThen(stream.turn.started.take(report), afterIfItEnded(true))
        : Effect.logWarning(
            "The Harness Adapter reported while no Turn ran on its stream; the report was passed over.",
            report._tag,
          );
    };
    const saveTurn = Effect.suspend(() => stream.turn.started.save);
    yield* stream.turn.started.captureBefore;
    const reported = yield* adapter.runTurn(start, handedOver).pipe(
      Stream.mapEffect(take),
      Stream.takeUntil(() => isOver(stream)),
      Stream.runDrain,
      Effect.raceFirst(Deferred.await(stream.endNow)),
      Effect.raceFirst(Effect.forever(Effect.andThen(Effect.sleep(textSaveInterval), saveTurn))),
      Effect.onInterrupt(() => saveTurn),
      Effect.exit,
    );
    if (Exit.isFailure(reported) && Cause.hasInterruptsOnly(reported.cause)) {
      return yield* Effect.interrupt;
    }
    const last = yield* whileTaking(
      Effect.sync(() => {
        stream.phase = "ended";
        return stream.turn.started;
      }),
    ).pipe(Effect.onInterrupt(() => saveTurn));
    if (!last.ended()) {
      yield* last.afterTheHarness(reported);
    }
    yield* last.captureAfter;
    yield* Fiber.awaitAll(afters);
  });

/**
 * Hands the user's stop to the Turn that runs on the stream, once, in one step: from then on it
 * takes no answer and no message. When no Turn runs, it does nothing.
 */
export const stopOnce = (stream: StreamState) =>
  Effect.sync(() => {
    if (turnRuns(stream) && !stream.turn.stopping) {
      stream.turn.stopping = true;
      Queue.offerUnsafe(stream.inputs, { _tag: "StopTurn" });
    }
  });

/**
 * Hands the Host's stop to the Turn on the stream, unless its end is saved already: it ends the
 * Harness's work as the user's stop does, so that the Harness keeps in its conversation that
 * its work was stopped, and the Turn is left to the Host's next start.
 */
export const stopForHost = (stream: StreamState) =>
  stream.turn.started.stopForHost(stopOnce(stream));

/**
 * Has the stream end once no Turn runs on it, also while it is held: at once when none runs.
 * Run under the permit of `taking`.
 */
export const endStream = (stream: StreamState) =>
  Effect.sync(() => {
    if (stream.phase === "open") {
      stream.phase = "ending";
    }
    if (!turnRuns(stream)) {
      Deferred.doneUnsafe(stream.endNow, Effect.void);
    }
  });

export const keepWhileRunning = (
  fibers: Map<SessionId, Fiber.Fiber<void>>,
  sessionId: SessionId,
  fiber: Fiber.Fiber<void>,
) => {
  fibers.set(sessionId, fiber);
  fiber.addObserver(() => {
    if (fibers.get(sessionId) === fiber) {
      fibers.delete(sessionId);
    }
  });
};
