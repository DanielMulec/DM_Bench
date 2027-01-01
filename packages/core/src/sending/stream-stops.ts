import { Deferred, Effect, Queue } from "effect";

import { takeBackNotTaken } from "./handing.ts";
import { leaveTheList } from "./owed-message.ts";
import { messagesOf, turnRuns } from "./stream-state.ts";
import type { StreamState } from "./stream-state.ts";

const noteStop = (stream: StreamState, by: "user" | "deleteOrHost") =>
  Effect.sync(() => {
    if (turnRuns(stream) && !stream.turn.stopping) {
      stream.turn.stopping = true;
      stream.stoppedByUser = by === "user";
      stream.turn.started.stopBegun();
      Deferred.doneUnsafe(stream.turn.stopAsked, Effect.void);
    }
  });

export const handStop = (stream: StreamState) =>
  Effect.sync(() => {
    const { turn } = stream;
    if (turnRuns(stream) && turn.stopping && !turn.stopHanded) {
      turn.stopHanded = true;
      Queue.offerUnsafe(stream.inputs, { _tag: "StopTurn" });
    }
  });

const takeBackOnceStopped = (stream: StreamState) =>
  Effect.suspend(() =>
    stream.turn.stopping
      ? Effect.map(takeBackNotTaken(stream), (back) => {
          stream.takenBackAtTheStop = [...stream.takenBackAtTheStop, ...back];
          const neverToBeHanded = messagesOf(stream.turn).filter(({ message }) =>
            stream.turn.started.neverHanded(message.id),
          );
          leaveTheList(neverToBeHanded);
        })
      : Effect.void,
  );

export const askStop = (stream: StreamState, by: "user" | "deleteOrHost") =>
  Effect.uninterruptible(Effect.andThen(noteStop(stream, by), takeBackOnceStopped(stream)));

export const stopForDelete = (stream: StreamState) =>
  Effect.andThen(askStop(stream, "deleteOrHost"), handStop(stream));

export const stopForHost = (stream: StreamState) =>
  Effect.uninterruptible(
    Effect.andThen(
      stream.turn.started.stopForHost(
        Effect.andThen(noteStop(stream, "deleteOrHost"), handStop(stream)),
      ),
      takeBackOnceStopped(stream),
    ),
  );

export const endStream = (stream: StreamState) =>
  Effect.sync(() => {
    if (stream.phase === "open") {
      stream.phase = "ending";
    }
    if (!turnRuns(stream)) {
      Deferred.doneUnsafe(stream.endNow, Effect.void);
    }
  });
