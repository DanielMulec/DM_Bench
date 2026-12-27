import { Effect, Fiber, FiberSet, Option } from "effect";

import { writeName } from "../conversation-names.ts";
import type { HarnessAdapter } from "../harness-contract.ts";
import type { SessionId } from "../shapes.ts";
import { madeTitle } from "../titles.ts";
import { keepWhileRunning } from "./running-turns.ts";
import type { SendingState } from "./state.ts";

/**
 * Writes the Session's title into its newest Harness Conversation once the write on its way has
 * ended, unless the Harness Adapter cannot name one, a Turn runs in the Session, whose end does
 * it, or the Session is being deleted. While a write is queued, a further title change queues
 * none: the write takes the newest title. Run under the permit of `taking`.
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
 * the call started from; a title it gives is written into the Harness Conversation as
 * `nameWhenQuiet` does.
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
