import { Deferred, Effect, Fiber, FiberSet, Option, Queue } from "effect";

import { writeName } from "../conversation-names.ts";
import type { NameWay } from "../conversation-names.ts";
import type { ConversationNotNamed, HarnessAdapter } from "../harness-contract.ts";
import type { SessionId } from "../shapes.ts";
import { madeTitle } from "../titles.ts";
import { keepWhileRunning } from "./open-streams.ts";
import type { NameHanded, OpenStream } from "./open-streams.ts";
import type { SendingState } from "./state.ts";

const notNamed = (message: string): ConversationNotNamed => ({
  _tag: "ConversationNotNamed",
  message,
});

const handToStream =
  (state: SendingState, stream: OpenStream) =>
  (name: string): Effect.Effect<void, ConversationNotNamed> =>
    Effect.flatMap(
      state.taking.withPermit(
        Effect.suspend(() => {
          if (stream.phase !== "open") {
            return Effect.succeedNone;
          }
          const handed: NameHanded = { name, answered: Deferred.makeUnsafe() };
          stream.naming = handed;
          return Effect.as(
            Queue.offer(stream.inputs, { _tag: "NameConversation", name }),
            Option.some(handed.answered),
          );
        }),
      ),
      Option.match({
        onNone: () =>
          Effect.fail(notNamed("The Session's stream was ending before it took the name.")),
        onSome: (answered) =>
          Effect.flatMap(Deferred.await(answered), (answer) => {
            if (answer === null) {
              return Effect.fail(
                notNamed("The Session's stream ended before the name was written."),
              );
            }
            return answer._tag === "NameWritten"
              ? Effect.void
              : Effect.fail(notNamed(answer.message));
          }),
      }),
    );

const wayNow = (
  state: SendingState,
  adapter: HarnessAdapter,
  sessionId: SessionId,
): NameWay | undefined => {
  if (state.deletions.has(sessionId)) {
    return undefined;
  }
  const stream = state.streams.get(sessionId);
  if (stream !== undefined) {
    return adapter.namesOnStream === true && stream.phase === "open"
      ? { _tag: "stream", hand: handToStream(state, stream) }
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
    const write = Effect.andThen(
      before === undefined ? Effect.void : Fiber.await(before),
      wayAsItBegins,
    ).pipe(
      Effect.flatMap((way) =>
        way === undefined
          ? Effect.void
          : writeName({
              way,
              projects: state.projects,
              records: state.records,
              harness: slot.value.id,
              sessionId,
            }),
      ),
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
