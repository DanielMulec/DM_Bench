import { Effect, Fiber, FiberSet, Option } from "effect";

import type { ImageId, SessionId } from "../shapes.ts";
import { deleteRequest } from "./client-requests.ts";
import type { OfSession } from "./client-requests.ts";
import { keepWhileRunning, stopGrace } from "./open-streams.ts";
import { endStream, stopOnce } from "./stream-stops.ts";
import type { OpenStream } from "./stream-state.ts";
import type { SendingState } from "./state.ts";

/** What a delete waits for, of what the Session runs as it begins. */
interface RunningForSession {
  /** Its open stream, which ends once its Harness Adapter has stopped what it ran. */
  readonly stream: OpenStream | undefined;
  /** Its title call on its way, which the delete ends. */
  readonly titleCall: Fiber.Fiber<void> | undefined;
  /** Its name write on its way, which is bounded by its own limit. */
  readonly naming: Fiber.Fiber<void> | undefined;
}

const endRunning = ({ naming, stream, titleCall }: RunningForSession): Effect.Effect<void> =>
  Effect.all(
    [
      ...(stream === undefined ? [] : [Fiber.await(stream.fiber)]),
      ...(titleCall === undefined ? [] : [Fiber.interrupt(titleCall)]),
      ...(naming === undefined ? [] : [Fiber.await(naming)]),
    ],
    { concurrency: "unbounded", discard: true },
  );

const removeOnceStopped = (
  state: SendingState,
  sessionId: SessionId,
  folder: string,
  runningThen: RunningForSession,
) =>
  Effect.gen(function* () {
    const stopped = yield* Effect.timeoutOption(endRunning(runningThen), stopGrace);
    if (Option.isNone(stopped)) {
      yield* Effect.logWarning(
        "The deleted Session's Harness Adapter did not stop what it ran in time; the Session is removed all the same.",
      );
    }
    const files = yield* state.images.namedIn(sessionId);
    yield* Effect.uninterruptible(
      Effect.andThen(state.records.remove(sessionId), state.settings.gone(sessionId)),
    );
    yield* removeWhatTheDeletedSessionLeftOutsideItsRecords(state, sessionId, folder, files);
  });

const removeWhatTheDeletedSessionLeftOutsideItsRecords = (
  state: SendingState,
  sessionId: SessionId,
  folder: string,
  files: ReadonlyArray<ImageId>,
) =>
  Effect.andThen(
    state.snapshots.removeSnapshotsOf(folder, sessionId),
    state.images.removeUnnamed(files),
  );

const beginDelete = (state: SendingState, sessionId: SessionId) =>
  state.taking.withPermit(
    Effect.uninterruptible(
      Effect.gen(function* () {
        const onItsWay = state.deletions.get(sessionId);
        if (onItsWay !== undefined) {
          return Option.some(onItsWay);
        }
        const found = yield* state.projects.session(sessionId);
        if (Option.isNone(found)) {
          return Option.none<Fiber.Fiber<void>>();
        }
        const stream = state.streams.get(sessionId);
        if (stream !== undefined) {
          yield* stopOnce(stream, "deleteOrHost");
          yield* endStream(stream);
        }
        const removal = yield* FiberSet.run(
          state.running,
          removeOnceStopped(state, sessionId, found.value.folder, {
            stream,
            titleCall: state.titleCalls.get(sessionId),
            naming: state.namings.get(sessionId),
          }),
        );
        keepWhileRunning(state.deletions, sessionId, removal);
        return Option.some(removal);
      }),
    ),
  );

/**
 * Deletes the Session as `Sending.delete` promises. The request keeps no Receipt, which would go
 * with the Session: asked again, it joins the delete on its way, begins one the Host's end cut, or
 * finds no Session.
 */
export const deleteSession = (state: SendingState, asked: OfSession) =>
  Effect.flatMap(
    Effect.andThen(
      state.receipts.answered(deleteRequest(asked)),
      beginDelete(state, asked.sessionId),
    ),
    Option.match({ onNone: () => Effect.void, onSome: Fiber.join }),
  );
