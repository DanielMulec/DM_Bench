import { Effect, Exit, Fiber, FiberSet, Option, Schema } from "effect";

import { owedPieces } from "../owed-work/kinds.ts";
import type { OwedWorkKind } from "../owed-work/kinds.ts";
import type { HoldId } from "../receipts.ts";
import { ImageId } from "../shapes.ts";
import type { SessionId } from "../shapes.ts";
import { deleteRequest } from "./client-requests.ts";
import type { SessionRequest } from "./client-requests.ts";
import { owedNoMore } from "./hand-over.ts";
import { keepWhileRunning } from "./on-its-way.ts";
import { stopGrace } from "./open-streams.ts";
import { endStream, stopForDelete } from "./stream-stops.ts";
import { messagesOf } from "./stream-state.ts";
import type { OpenStream } from "./stream-state.ts";
import type { SendingState } from "./state.ts";

/** What a delete waits for, of what the Session runs as it begins. */
interface RunningForSession {
  /** Its open stream, which ends once its Harness Adapter has stopped what it ran. */
  readonly stream: OpenStream | undefined;
  /** Its title call on its way, which the delete ends. */
  readonly titleCall: Fiber.Fiber<unknown, unknown> | undefined;
  /** Its name write on its way, which is bounded by its own limit. */
  readonly naming: Fiber.Fiber<unknown, unknown> | undefined;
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

const leftovers = owedPieces(
  "removeLeftovers",
  Schema.Struct({ folder: Schema.String, files: Schema.Array(ImageId) }),
);

/**
 * Removing what a deleted Session left outside the database: its Snapshots, and its stored files that
 * no other message names. Both are tried, whichever fails.
 */
export const removingLeftovers = ({ images, snapshots }: SendingState): OwedWorkKind =>
  leftovers.kind({
    atHostStart: "takenUpAgain",
    carryOut: Effect.fnUntraced(function* (sessionId, { files, folder }) {
      const refs = yield* Effect.exit(snapshots.removeSnapshotsOf(folder, sessionId));
      const stored = yield* Effect.exit(images.removeUnnamed(files));
      yield* Exit.asVoidAll([refs, stored]);
    }),
  });

// A Host that ends while what the Session runs is stopping has answered nobody, and keeps the Session
// until a delete is asked again; its records go in the one step that owes the rest (ADR 0024).
const removeOnceStopped = (
  state: SendingState,
  sessionId: SessionId,
  folder: string,
  runningThen: RunningForSession,
) =>
  Effect.gen(function* () {
    const { stream } = runningThen;
    const stopped = yield* Effect.timeoutOption(endRunning(runningThen), stopGrace);
    if (Option.isNone(stopped)) {
      yield* Effect.logWarning(
        "The deleted Session's Harness Adapter did not stop what it ran in time; the Session is removed all the same.",
      );
    }
    const files = yield* state.images.namedIn(sessionId);
    const owes = state.owedWork.owe(sessionId, leftovers.owes({ folder, files }));
    yield* Effect.uninterruptible(
      Effect.gen(function* () {
        yield* state.records.remove(sessionId, owes);
        yield* state.settings.gone(sessionId);
        yield* state.owedWork.endRemoved(sessionId);
        yield* owedNoMore(state, stream === undefined ? [] : messagesOf(stream.turn));
        state.secondSnapshots.delete(sessionId);
        yield* state.owedWork.wake(sessionId);
      }),
    );
  });

const beginDelete = (state: SendingState, sessionId: SessionId, holdId: HoldId) =>
  state.taking.withPermit(
    Effect.uninterruptible(
      Effect.gen(function* () {
        const onItsWay = state.deletions.get(sessionId);
        if (onItsWay !== undefined) {
          onItsWay.addObserver(holdId());
          return Option.some(onItsWay);
        }
        const found = yield* state.projects.session(sessionId);
        if (Option.isNone(found)) {
          return Option.none<Fiber.Fiber<void>>();
        }
        const stream = state.streams.get(sessionId);
        if (stream !== undefined) {
          yield* stopForDelete(stream);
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
        removal.addObserver(holdId());
        keepWhileRunning(state.deletions, sessionId, removal);
        return Option.some(removal);
      }),
    ),
  );

/**
 * Deletes the Session as `Sending.delete` promises, its id held for it until the Session is gone.
 * It keeps no Receipt, which would go with it: asked again, it joins that delete or finds none.
 */
export const deleteSession = (state: SendingState, asked: SessionRequest) =>
  Effect.flatMap(
    state.receipts.once(deleteRequest(asked), (_keep, holdId) =>
      beginDelete(state, asked.sessionId, holdId),
    ),
    Option.match({ onNone: () => Effect.void, onSome: Fiber.join }),
  );
