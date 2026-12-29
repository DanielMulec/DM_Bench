import { Deferred, Effect, Fiber, FiberSet, Option, Queue } from "effect";

import { nameLimit, nameToWrite, triedAgain, writeNameIntoFile } from "../conversation-names.ts";
import type { NameToWrite, NameWrite } from "../conversation-names.ts";
import type { HarnessAdapter } from "../harness-contract.ts";
import type { SessionId } from "../shapes.ts";
import { madeTitle } from "../titles.ts";
import { keepWhileRunning } from "./open-streams.ts";
import type { NameHanded, OpenStream } from "./open-streams.ts";
import type { SendingState } from "./state.ts";

const handToStream = (state: SendingState, stream: OpenStream, name: string) =>
  state.taking.withPermit(
    Effect.sync(() => {
      if (stream.phase !== "open") {
        return undefined;
      }
      stream.namesHanded += 1;
      const handed: NameHanded = { attempt: stream.namesHanded, answered: Deferred.makeUnsafe() };
      stream.naming = handed;
      Queue.offerUnsafe(stream.inputs, { _tag: "NameConversation", attempt: handed.attempt, name });
      return handed;
    }),
  );

const giveUp = (state: SendingState, stream: OpenStream, handed: NameHanded) =>
  state.taking.withPermit(
    Effect.sync(() => {
      if (stream.naming === handed) {
        stream.naming = null;
      }
    }),
  );

const keepWhereNamed = Effect.fnUntraced(function* (
  write: NameWrite,
  { conversation, title }: NameToWrite,
  named: string,
) {
  if (conversation.conversationId === null || conversation.conversationId === named) {
    return yield* write.records.keepNameWritten(conversation.id, title);
  }
  const newest = yield* write.records.conversationNameOf(write.sessionId, write.harness);
  if (Option.isSome(newest) && newest.value.conversationId === named) {
    return yield* write.records.keepNameWritten(newest.value.id, title);
  }
  return yield* Effect.logInfo(
    "The Harness named a conversation DM Bench has not recorded yet; no name is kept as written.",
  );
});

const writeNameOnStream = Effect.fnUntraced(function* (
  state: SendingState,
  stream: OpenStream,
  write: NameWrite,
) {
  const toWrite = yield* nameToWrite(write);
  if (Option.isNone(toWrite)) {
    return;
  }
  const handed = yield* handToStream(state, stream, toWrite.value.title);
  if (handed === undefined) {
    return yield* Effect.logInfo(
      "The Session's stream was ending as its title was handed over; it is written once the stream has ended.",
    );
  }
  const answer = yield* Effect.timeoutOption(Deferred.await(handed.answered), nameLimit);
  if (Option.isNone(answer) || answer.value === null) {
    yield* giveUp(state, stream, handed);
    // The Harness may still write it, as Claude Code can once its query started late (#91).
    yield* write.records.keepNameWritten(toWrite.value.conversation.id, null);
    return yield* Effect.logWarning(
      Option.isNone(answer)
        ? `Naming the Harness Conversation was given up at its limit; ${triedAgain}.`
        : `The Session's stream ended before the Harness answered its name; ${triedAgain}.`,
    );
  }
  if (answer.value._tag === "NameRefused") {
    return yield* Effect.logWarning(
      `The Harness Conversation was not named; ${triedAgain}.`,
      answer.value.message,
    );
  }
  yield* keepWhereNamed(write, toWrite.value, answer.value.conversationId);
});

type NameWay =
  | { readonly _tag: "stream"; readonly stream: OpenStream }
  | {
      readonly _tag: "file";
      readonly nameConversation: NonNullable<HarnessAdapter["nameConversation"]>;
    };

const wayNow = (
  state: SendingState,
  adapter: HarnessAdapter,
  sessionId: SessionId,
): NameWay | undefined => {
  if (state.hostStops || state.deletions.has(sessionId)) {
    return undefined;
  }
  const stream = state.streams.get(sessionId);
  if (stream !== undefined) {
    return adapter.namesOnStream === true && stream.phase === "open"
      ? { _tag: "stream", stream }
      : undefined;
  }
  const { nameConversation } = adapter;
  return nameConversation === undefined ? undefined : { _tag: "file", nameConversation };
};

/**
 * Writes the Session's title once the write on its way has ended: to its open stream, else into the
 * conversation's file; a stream that ends writes it as it has. Run under the permit of `taking`.
 */
export const writeTitle = (state: SendingState, sessionId: SessionId) =>
  Effect.suspend(() => {
    const { namings, queuedNamings, slot } = state;
    if (
      Option.isNone(slot) ||
      queuedNamings.has(sessionId) ||
      wayNow(state, slot.value.adapter, sessionId) === undefined
    ) {
      return Effect.void;
    }
    const before = namings.get(sessionId);
    queuedNamings.add(sessionId);
    const wayAsItBegins = state.taking.withPermit(
      Effect.sync(() => {
        queuedNamings.delete(sessionId);
        return wayNow(state, slot.value.adapter, sessionId);
      }),
    );
    const named: NameWrite = {
      projects: state.projects,
      records: state.records,
      harness: slot.value.id,
      sessionId,
    };
    const write = Effect.andThen(
      before === undefined ? Effect.void : Fiber.await(before),
      wayAsItBegins,
    ).pipe(
      Effect.flatMap((way) => {
        if (way === undefined) {
          return Effect.void;
        }
        return way._tag === "stream"
          ? writeNameOnStream(state, way.stream, named)
          : writeNameIntoFile(way.nameConversation, named);
      }),
    );
    return FiberSet.run(state.running, write).pipe(
      Effect.tap((fiber) => Effect.sync(() => keepWhileRunning(namings, sessionId, fiber))),
      Effect.asVoid,
    );
  });

/**
 * Makes the title and gives it to the Session, unless the Session's title changed from the one
 * the call started from; a title it gives is written into the Harness Conversation as
 * `writeTitle` does.
 */
export const titleCall = (
  state: SendingState,
  sessionId: SessionId,
  from: string,
  makeTitle: NonNullable<HarnessAdapter["makeTitle"]>,
  text: string,
) =>
  madeTitle(makeTitle, text).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.void,
        onSome: (made) =>
          made === from
            ? Effect.void
            : Effect.flatMap(state.projects.replaceTitle(sessionId, from, made), (replaced) =>
                replaced
                  ? state.taking.withPermit(writeTitle(state, sessionId))
                  : Effect.logInfo("The made title was dropped: the title had changed."),
              ),
      }),
    ),
  );
