import { Effect, Option, Schema } from "effect";

import { owedPieces } from "../owed-work/kinds.ts";
import type { OwedWorkKind } from "../owed-work/kinds.ts";
import type { Saved } from "../session-records/changes.ts";
import { SessionItemId } from "../shapes.ts";
import type { SessionId } from "../shapes.ts";
import { madeTitle } from "../titles.ts";
import { oweHandOver } from "./hand-over.ts";
import { oweName } from "./naming.ts";
import { runForThePiece } from "./on-its-way.ts";
import type { SendingState } from "./state.ts";

const titles = owedPieces(
  "makeTitle",
  Schema.Struct({ message: SessionItemId, firstTitle: Schema.String }),
);

const adapterOf = ({ slot }: SendingState) => Option.getOrUndefined(slot)?.adapter;

const makeTitle = Effect.fnUntraced(function* (
  state: SendingState,
  sessionId: SessionId,
  { firstTitle, message }: { readonly message: SessionItemId; readonly firstTitle: string },
) {
  const adapter = adapterOf(state);
  const session = Option.getOrUndefined(yield* state.projects.session(sessionId));
  const content = Option.getOrUndefined(yield* state.records.item(sessionId, message))?.content;
  if (
    adapter?.makeTitle === undefined ||
    session?.title !== firstTitle ||
    content?._tag !== "UserMessage"
  ) {
    return;
  }
  const made = Option.getOrElse(
    yield* madeTitle(adapter.makeTitle, content.text),
    () => firstTitle,
  );
  if (made === firstTitle) {
    return;
  }
  const replaced = yield* state.taking.withPermit(
    state.projects.replaceTitle(sessionId, firstTitle, made, oweName(state, sessionId)),
  );
  yield* replaced
    ? state.owedWork.wake(sessionId)
    : Effect.logInfo("The made title was dropped: the title had changed.");
});

/**
 * Making the one title that replaces the title a Session's first message gave it, beside its Turn. A
 * title changed since, as by a rename, stays; a call that made none is given up, as `madeTitle` says.
 */
export const makingTitles = (state: SendingState): OwedWorkKind =>
  titles.kind({
    atHostStart: "takenUpAgain",
    besideTheRest: true,
    carryOut: (sessionId, piece) =>
      runForThePiece(state, state.titleCalls, sessionId, makeTitle(state, sessionId, piece)),
  });

/**
 * Owes what follows from a message of the user's, in the transaction that saves it: its hand-over,
 * and a title of the Session's where the message gave it its first one and the Harness Adapter makes
 * titles.
 */
export const oweForMessage =
  (state: SendingState, sessionId: SessionId, message: SessionItemId) =>
  ({ firstTitle }: Saved): Effect.Effect<void> =>
    Effect.andThen(
      oweHandOver(state, sessionId, message),
      firstTitle === null || adapterOf(state)?.makeTitle === undefined
        ? Effect.void
        : state.owedWork.owe(sessionId, titles.owes({ message, firstTitle })),
    );
