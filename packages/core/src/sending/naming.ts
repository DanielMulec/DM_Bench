import { Clock, Deferred, Duration, Effect, Fiber, FiberSet, Option, Queue } from "effect";

import { nameLimit, nameToWrite, triedAgain, writeNameIntoFile } from "../conversation-names.ts";
import type { NameToWrite, NameWrite } from "../conversation-names.ts";
import type { HarnessAdapter } from "../harness-contract.ts";
import type { SessionId } from "../shapes.ts";
import { madeTitle } from "../titles.ts";
import { keepWhileRunning } from "./open-streams.ts";
import type { NameHanded, OpenStream, StreamState } from "./open-streams.ts";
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
  const answer = yield* Effect.timeoutOption(
    Deferred.await(handed.answered),
    Duration.millis(left),
  );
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
  yield* keepWhereNamed(state, stream, write, toWrite.value, answer.value.conversationId);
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
  if (stopsOrGoes(state, sessionId)) {
    return undefined;
  }
  const stream = state.streams.get(sessionId);
  if (stream !== undefined) {
    return adapter.namesOnStream === true && stream.phase === "open" && !stream.waitsForNaming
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
