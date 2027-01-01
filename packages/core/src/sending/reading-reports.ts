import { Deferred, Effect, Exit, Semaphore, Stream } from "effect";
import type { Array as Arr, Cause } from "effect";

import type { HarnessReport } from "../harness-contract.ts";

interface ReadingReports {
  /** The reports in their order, each read as it is asked for, or before that by a run of `over`. */
  readonly reading: (reports: Stream.Stream<HarnessReport>) => Stream.Stream<HarnessReport>;
  /**
   * Ends once the last report is read, and for that reads on while it runs, also while the report
   * before is still being taken.
   */
  readonly over: Effect.Effect<void>;
}

export const readingReports = (): ReadingReports => {
  const atTheEnd = Deferred.makeUnsafe<void>();
  let mayReadOn = false;
  let isReadingOn = false;
  let readOn: Effect.Effect<void> = Effect.void;
  const goesOn = () => mayReadOn && !Deferred.isDoneUnsafe(atTheEnd);
  const reading: ReadingReports["reading"] = (reports) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const pull = yield* Stream.toPull(reports);
        const scope = yield* Effect.scope;
        const oneAtATime = yield* Semaphore.make(1);
        const readAhead: Array<Exit.Exit<Arr.NonEmptyReadonlyArray<HarnessReport>, Cause.Done>> =
          [];
        const readNext = Effect.map(Effect.exit(pull), (read) => {
          readAhead.push(read);
          if (Exit.isFailure(read)) {
            Deferred.doneUnsafe(atTheEnd, Effect.void);
          }
        });
        const readNextIfItGoesOn = oneAtATime.withPermit(
          Effect.suspend(() => {
            isReadingOn = goesOn();
            return isReadingOn ? Effect.as(readNext, true) : Effect.succeed(false);
          }),
        );
        const readOnToTheEnd: Effect.Effect<void> = Effect.flatMap(readNextIfItGoesOn, (again) =>
          again ? readOnToTheEnd : Effect.void,
        );
        readOn = Effect.suspend(() => {
          if (isReadingOn) {
            return Effect.void;
          }
          isReadingOn = true;
          return Effect.asVoid(Effect.forkIn(readOnToTheEnd, scope));
        });
        const taken = Effect.suspend(() => readAhead.shift() ?? pull);
        return Stream.fromPull(
          Effect.succeed(
            Effect.suspend(() => (readAhead.length > 0 ? taken : oneAtATime.withPermit(taken))),
          ),
        );
      }),
    );
  const over = Effect.suspend(() => {
    mayReadOn = true;
    return Effect.andThen(readOn, Deferred.await(atTheEnd));
  }).pipe(
    Effect.ensuring(
      Effect.sync(() => {
        mayReadOn = false;
      }),
    ),
  );
  return { reading, over };
};
