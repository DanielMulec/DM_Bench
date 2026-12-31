import { Clock, Deferred, Duration, Effect, Option, Queue, Schema } from "effect";

import { nameLimit, nameToWrite, triedAgain, writeNameIntoFile } from "../conversation-names.ts";
import type { NameToWrite, NameWrite } from "../conversation-names.ts";
import { owedPieces } from "../owed-work.ts";
import type { OwedWorkKind } from "../owed-work.ts";
import type { SessionId } from "../shapes.ts";
import { runForThePiece } from "./on-its-way.ts";
import type { NameHanded, OpenStream, StreamState } from "./stream-state.ts";
import type { SendingState } from "./state.ts";

const handToStream = (state: SendingState, stream: OpenStream, write: NameWrite, name: string) =>
  state.taking.withPermit(
    Effect.flatMap(Clock.currentTimeMillis, (now) =>
      Effect.sync(() => {
        if (stream.phase !== "open" || stopsOrGoes(state, write.sessionId)) {
          return undefined;
        }
        stream.namesHanded += 1;
        const attempt = stream.namesHanded;
        const until = now + Duration.toMillis(nameLimit);
        const handed: NameHanded = { attempt, until, answered: Deferred.makeUnsafe() };
        stream.naming = handed;
        Queue.offerUnsafe(stream.inputs, { _tag: "NameConversation", attempt, name, until });
        return handed;
      }),
    ),
  );

const stopsOrGoes = (state: SendingState, sessionId: SessionId): boolean =>
  state.hostStops || state.deletions.has(sessionId);

/**
 * Keeps the name the Harness wrote ahead of DM Bench's record of its conversation, once that
 * conversation is the Session's newest. Run under the permit of `taking`.
 */
export const keepNamedAhead = (state: SendingState, stream: StreamState, sessionId: SessionId) =>
  Effect.suspend(() => {
    const ahead = stream.namedAhead;
    const harness = Option.getOrUndefined(state.slot)?.id;
    if (ahead === null || harness === undefined) {
      return Effect.void;
    }
    return Effect.flatMap(state.records.conversationNameOf(sessionId, harness), (newest) => {
      if (Option.isNone(newest) || newest.value.conversationId !== ahead.conversationId) {
        return Effect.void;
      }
      stream.namedAhead = null;
      return state.records.keepNameWritten(newest.value.id, ahead.name);
    });
  });

const giveUp = (state: SendingState, stream: OpenStream, handed: NameHanded) =>
  state.taking.withPermit(
    Effect.sync(() => {
      if (stream.naming === handed) {
        stream.naming = null;
      }
    }),
  );

const keepWhereNamed = (
  state: SendingState,
  stream: OpenStream,
  write: NameWrite,
  { conversation, title }: NameToWrite,
  named: string,
) => {
  if (conversation.conversationId === null || conversation.conversationId === named) {
    return write.records.keepNameWritten(conversation.id, title);
  }
  return state.taking.withPermit(
    Effect.andThen(
      Effect.sync(() => {
        stream.namedAhead = { conversationId: named, name: title };
      }),
      keepNamedAhead(state, stream, write.sessionId),
    ),
  );
};

const writeNameOnStream = Effect.fnUntraced(function* (
  state: SendingState,
  stream: OpenStream,
  write: NameWrite,
) {
  const toWrite = yield* nameToWrite(write, stream.namedAhead?.name);
  if (Option.isNone(toWrite)) {
    return;
  }
  const handed = yield* handToStream(state, stream, write, toWrite.value.title);
  if (handed === undefined) {
    return yield* Effect.logInfo("The Session's stream took no title: it ends, or the Host stops.");
  }
  const left = Math.max(0, handed.until - (yield* Clock.currentTimeMillis));
  // The Turn's stop, which ends the stream, waits behind this piece on the list (ADR 0024).
  const answer = yield* Deferred.await(handed.answered).pipe(
    Effect.raceFirst(Effect.as(Deferred.await(stream.turn.stopAsked), null)),
    Effect.timeoutOption(Duration.millis(left)),
  );
  if (Option.isNone(answer) || answer.value === null) {
    yield* giveUp(state, stream, handed);
    // The Harness may still write it, as Claude Code can once its query started late (#91).
    yield* write.records.keepNameWritten(toWrite.value.conversation.id, null);
    return yield* Effect.logWarning(
      Option.isNone(answer)
        ? `Naming the Harness Conversation was given up at its limit; ${triedAgain}.`
        : `The Session's stream ended or was stopped before the Harness answered its name; ${triedAgain}.`,
    );
  }
  if (answer.value._tag === "NameRefused") {
    return yield* Effect.logWarning(
      `The Harness Conversation was not named; ${triedAgain}.`,
      answer.value.message,
    );
  }
  yield* keepWhereNamed(state, stream, write, toWrite.value, answer.value.conversationId);
});

type NameWay = { readonly _tag: "stream"; readonly stream: OpenStream } | { readonly _tag: "file" };

const wayNow = (state: SendingState, sessionId: SessionId): NameWay | undefined => {
  const adapter = Option.getOrUndefined(state.slot)?.adapter;
  if (adapter === undefined || state.deletions.has(sessionId)) {
    return undefined;
  }
  const stream = state.streams.get(sessionId);
  if (stream !== undefined) {
    return adapter.namesOnStream === true && stream.phase === "open"
      ? { _tag: "stream", stream }
      : undefined;
  }
  return adapter.nameConversation === undefined ? undefined : { _tag: "file" };
};

const onStream = owedPieces("nameOnStream", Schema.Struct({}));
const intoFile = owedPieces("nameIntoFile", Schema.Struct({}));

const nameWriteOf = (state: SendingState, sessionId: SessionId, harness: string): NameWrite => ({
  projects: state.projects,
  records: state.records,
  harness,
  sessionId,
});

/**
 * Handing the Session's title to its open stream. Where the Host's start cancels it, the title is
 * owed to the conversation's file, which no stream holds by then.
 */
export const namingOnStream = (state: SendingState): OwedWorkKind =>
  onStream.kind({
    atHostStart: "cancelled",
    onceCancelled: (sessionId) => state.owedWork.owe(sessionId, intoFile.owes({})),
    carryOut: (sessionId) => {
      const written = Effect.suspend(() => {
        const way = wayNow(state, sessionId);
        return Option.isSome(state.slot) && way?._tag === "stream"
          ? writeNameOnStream(state, way.stream, nameWriteOf(state, sessionId, state.slot.value.id))
          : Effect.void;
      });
      return runForThePiece(state, state.namings, sessionId, written);
    },
  });

/**
 * Writing the Session's title into the file of its newest Harness Conversation. No stream holds the
 * file meanwhile: one opened since starts its Harness with a message, whose hand-over waits behind.
 */
export const namingIntoFile = (state: SendingState): OwedWorkKind =>
  intoFile.kind({
    atHostStart: "takenUpAgain",
    carryOut: (sessionId) => {
      const slot = Option.getOrUndefined(state.slot);
      return slot?.adapter.nameConversation === undefined
        ? Effect.void
        : runForThePiece(
            state,
            state.namings,
            sessionId,
            writeNameIntoFile(
              slot.adapter.nameConversation,
              nameWriteOf(state, sessionId, slot.id),
            ),
          );
    },
  });

/**
 * Owes the Session's title to its Harness Conversation, on its open stream, else into the
 * conversation's file; one whose stream ends is owed by that end. Run under the permit of `taking`,
 * inside the transaction that gives the Session the title.
 */
export const oweName = (state: SendingState, sessionId: SessionId): Effect.Effect<void> =>
  Effect.suspend(() => {
    const way = wayNow(state, sessionId);
    return way === undefined
      ? Effect.void
      : state.owedWork.owe(sessionId, (way._tag === "stream" ? onStream : intoFile).owes({}));
  });

/**
 * As `oweName`, once a stream of the Session has ended, where its title is not the name last written.
 * While the Host stops, its next start writes it.
 */
export const oweNameNotWritten = Effect.fnUntraced(function* (
  state: SendingState,
  sessionId: SessionId,
) {
  const harness = Option.getOrUndefined(state.slot)?.id;
  if (
    harness !== undefined &&
    Option.isSome(yield* nameToWrite(nameWriteOf(state, sessionId, harness)))
  ) {
    yield* oweName(state, sessionId);
    yield* state.owedWork.wake(sessionId);
  }
});
