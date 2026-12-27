import { Effect, Fiber, FiberSet, Option } from "effect";

import { writeName } from "../conversation-names.ts";
import type { HarnessAdapter } from "../harness-contract.ts";
import type { SessionId } from "../shapes.ts";
import { madeTitle } from "../titles.ts";
import { keepWhileRunning } from "./running-turns.ts";
import type { SendingState } from "./state.ts";

/**
 * Starts writing the Session's title into its newest Harness Conversation, unless a Turn runs
 * in the Session, whose end does it, the Harness Adapter cannot name one, a write is queued
 * already, or the Session is being deleted; after the write on its way, if there is one. Run
 * under the permit of `taking`. As the write begins, whether no Turn runs is read again under
 * that permit: a Turn that started meanwhile writes the title once it has ended, and a delete
 * that began meanwhile leaves nothing to name.
 */
export const nameWhenQuiet = (state: SendingState, sessionId: SessionId) =>
  Effect.suspend(() => {
    const { deletions, lastTurns, namings, projects, queuedNamings, records, slot } = state;
    const nameConversation = Option.getOrUndefined(slot)?.adapter.nameConversation;
    if (
      Option.isNone(slot) ||
      nameConversation === undefined ||
      lastTurns.has(sessionId) ||
      queuedNamings.has(sessionId) ||
      deletions.has(sessionId)
    ) {
      return Effect.void;
    }
    const before = namings.get(sessionId);
    queuedNamings.add(sessionId);
    const stillQuietAsItBegins = state.taking.withPermit(
      Effect.sync(() => {
        queuedNamings.delete(sessionId);
        return !lastTurns.has(sessionId) && !deletions.has(sessionId);
      }),
    );
    const write = Effect.andThen(
      before === undefined ? Effect.void : Fiber.await(before),
      stillQuietAsItBegins,
    ).pipe(
      Effect.flatMap((quiet) =>
        quiet
          ? writeName({
              nameConversation,
              projects,
              records,
              harness: slot.value.id,
              sessionId,
            })
          : Effect.void,
      ),
    );
    return FiberSet.run(state.running, write).pipe(
      Effect.tap((fiber) => Effect.sync(() => keepWhileRunning(namings, sessionId, fiber))),
      Effect.asVoid,
    );
  });

/**
 * Makes the title and gives it to the Session, unless the Session's title changed from the one
 * the call started from, and then writes it into the Session's Harness Conversation.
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
                  ? state.taking.withPermit(nameWhenQuiet(state, sessionId))
                  : Effect.logInfo("The made title was dropped: the title had changed."),
              ),
      }),
    ),
  );
