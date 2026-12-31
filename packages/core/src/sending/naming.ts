import { Clock, Deferred, Duration, Effect, Option, Queue, Schema } from "effect";

import { nameLimit, nameToWrite, triedAgain, writeNameIntoFile } from "../conversation-names.ts";
import type { NameToWrite, NameWrite } from "../conversation-names.ts";
import { owedPieces } from "../owed-work/kinds.ts";
import type { OwedWork } from "../owed-work.ts";
import type { OwedWorkKind } from "../owed-work/kinds.ts";
import type { SessionId } from "../shapes.ts";
import { runForThePiece } from "./on-its-way.ts";
import { turnRuns } from "./stream-state.ts";
import type { NameHanded, OpenStream, StreamState } from "./stream-state.ts";
import type { SendingState } from "./state.ts";

const handToStream = (state: SendingState, stream: OpenStream, write: NameWrite, name: string) =>
  state.taking.withPermit(
    Effect.flatMap(Clock.currentTimeMillis, (now) =>
      Effect.sync(() => {
        const stopped = turnRuns(stream) && stream.turn.stopping;
        if (stream.phase !== "open" || stopped || stopsOrGoes(state, write.sessionId)) {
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

const isNamedOnStream = Effect.fnUntraced(function* (
  state: SendingState,
  stream: OpenStream,
  write: NameWrite,
) {
  const toWrite = yield* nameToWrite(write, stream.namedAhead?.name);
  if (Option.isNone(toWrite)) {
    return true;
  }
  const handed = yield* handToStream(state, stream, write, toWrite.value.title);
  if (handed === undefined) {
    yield* Effect.logInfo("The Session's stream took no title: it ends, or the Host stops.");
    return false;
  }
  const left = Math.max(0, handed.until - (yield* Clock.currentTimeMillis));
  const answer = yield* Deferred.await(handed.answered).pipe(
    Effect.raceFirst(Effect.as(Deferred.await(stream.turn.stopAsked), null)),
    Effect.timeoutOption(Duration.millis(left)),
  );
  if (Option.isNone(answer) || answer.value === null) {
    yield* giveUp(state, stream, handed);
    // The Harness may still write it, as Claude Code can once its query started late (#91).
    yield* write.records.keepNameWritten(toWrite.value.conversation.id, null);
    yield* Effect.logWarning(
      Option.isNone(answer)
        ? `Naming the Harness Conversation was given up at its limit; ${triedAgain}.`
        : `The Session's stream ended or was stopped before the Harness answered its name; ${triedAgain}.`,
    );
    return false;
  }
  if (answer.value._tag === "NameRefused") {
    yield* Effect.logWarning(
      `The Harness Conversation was not named; ${triedAgain}.`,
      answer.value.message,
    );
    return false;
  }
  yield* keepWhereNamed(state, stream, write, toWrite.value, answer.value.conversationId);
  return true;
});

const onStream = owedPieces("nameOnStream", Schema.Struct({ stream: Schema.String }));
const intoFile = owedPieces("nameIntoFile", Schema.Struct({ titleRevision: Schema.Int }));

export const nameOnStreamKind = onStream.name;

const nameWriteOf = (state: SendingState, sessionId: SessionId, harness: string): NameWrite => ({
  projects: state.projects,
  records: state.records,
  harness,
  sessionId,
});

const titleForTheFile = Effect.fnUntraced(function* (
  { records, slot }: SendingState,
  sessionId: SessionId,
) {
  const harness = Option.getOrUndefined(slot)?.id;
  const conversation =
    harness === undefined
      ? undefined
      : Option.getOrUndefined(yield* records.conversationNameOf(sessionId, harness));
  return conversation === undefined
    ? undefined
    : intoFile.owes({ titleRevision: conversation.titleRevision });
});

const oweIntoFile = (
  state: SendingState,
  sessionId: SessionId,
  owe: OwedWork["Service"]["owe"],
): Effect.Effect<void> =>
  Effect.flatMap(titleForTheFile(state, sessionId), (piece) =>
    piece === undefined ? Effect.void : owe(sessionId, piece),
  );

/**
 * Handing the Session's title to the stream it was owed to, and to no other. One that stream did not
 * write is owed to the conversation's file in its place, as is one that the Host's start cancels.
 */
export const namingOnStream = (state: SendingState): OwedWorkKind =>
  onStream.kind({
    atHostStart: "cancelled",
    onceCancelled: (sessionId) => oweIntoFile(state, sessionId, state.owedWork.oweOnce),
    carryOut: (sessionId, piece) => {
      const written = Effect.suspend(() => {
        const harness = Option.getOrUndefined(state.slot)?.id;
        const stream = state.streams.get(sessionId);
        return harness !== undefined && stream?.id === piece.stream
          ? isNamedOnStream(state, stream, nameWriteOf(state, sessionId, harness))
          : Effect.succeed(false);
      });
      return Effect.flatMap(runForThePiece(state, state.namings, sessionId, written), (isWritten) =>
        isWritten === true ? Effect.undefined : titleForTheFile(state, sessionId),
      );
    },
  });

/**
 * Writing the Session's title into the file of its newest Harness Conversation, due while no stream
 * holds that. A stream that is to open waits for it: its message's hand-over is behind it, or it goes
 * past that where the stream replaces another. A title that another replaced since is not written.
 */
export const namingIntoFile = (state: SendingState): OwedWorkKind =>
  intoFile.kind({
    atHostStart: "takenUpAgain",
    passes: (sessionId) =>
      state.waitingForTheFile.has(sessionId) ? [state.handingOver.name, nameOnStreamKind] : [],
    isDue: (sessionId) => !state.holding.has(sessionId),
    carryOut: (sessionId, { titleRevision }) => {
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
              titleRevision,
            ),
          );
    },
    onGivenUp: Effect.fnUntraced(function* (sessionId, { titleRevision }) {
      const harness = Option.getOrUndefined(state.slot)?.id;
      const conversation =
        harness === undefined
          ? Option.none()
          : yield* state.records.conversationNameOf(sessionId, harness);
      if (Option.isSome(conversation)) {
        yield* state.records.keepNameGivenUp(conversation.value.id, titleRevision);
      }
    }),
  });

/**
 * Owes the Session's title to its Harness Conversation: on its open stream, else into the
 * conversation's file, once a stream that ends holds it no more. Run under the permit of `taking`,
 * inside the transaction that gives the Session the title.
 */
export const oweName = (state: SendingState, sessionId: SessionId): Effect.Effect<void> =>
  Effect.suspend(() => {
    const adapter = Option.getOrUndefined(state.slot)?.adapter;
    if (adapter === undefined || state.deletions.has(sessionId)) {
      return Effect.void;
    }
    const stream = state.streams.get(sessionId);
    if (adapter.namesOnStream === true && stream?.phase === "open") {
      return state.owedWork.owe(sessionId, onStream.owes({ stream: stream.id }));
    }
    return adapter.nameConversation === undefined
      ? Effect.void
      : oweIntoFile(state, sessionId, state.owedWork.owe);
  });

/**
 * Owes the Session's title to the conversation's file once a stream of the Session has ended, where it
 * is neither the name last written nor one given up: also where another stream is to follow, which is
 * handed no title but one given to it. While the Host stops, its next start writes it.
 */
export const oweNameNotWritten = Effect.fnUntraced(function* (
  state: SendingState,
  sessionId: SessionId,
) {
  const slot = Option.getOrUndefined(state.slot);
  if (slot?.adapter.nameConversation === undefined || state.deletions.has(sessionId)) {
    return;
  }
  const toWrite = Option.getOrUndefined(yield* nameToWrite(nameWriteOf(state, sessionId, slot.id)));
  if (
    toWrite !== undefined &&
    toWrite.conversation.titleRevision !== toWrite.conversation.nameGivenUp
  ) {
    yield* oweIntoFile(state, sessionId, state.owedWork.oweOnce);
  }
});

/**
 * Has a stream that replaced another wait, unless its Turn is stopped meanwhile, for the titles owed to
 * the conversation's file, which are written before what waits for the stream, and then runs `holds`.
 */
export const onceTheFileIsNamed = (
  { owedWork, waitingForTheFile }: SendingState,
  { turn }: StreamState,
  sessionId: SessionId,
  holds: Effect.Effect<void>,
): Effect.Effect<void> =>
  Effect.sync(() => waitingForTheFile.add(sessionId)).pipe(
    Effect.andThen(owedWork.wake(sessionId)),
    Effect.andThen(
      Effect.raceFirst(
        owedWork.onceNoneOf(sessionId, intoFile.name, holds),
        Deferred.await(turn.stopAsked),
      ),
    ),
    Effect.ensuring(Effect.sync(() => waitingForTheFile.delete(sessionId))),
  );
