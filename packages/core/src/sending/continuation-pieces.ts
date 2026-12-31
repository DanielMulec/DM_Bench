import { Effect, Schema } from "effect";

import { owedPieces } from "../owed-work/kinds.ts";
import type { OwedWork } from "../owed-work.ts";
import type { OwedAtTheStart } from "../session-records/sorting-out.ts";
import { TurnId } from "../shapes.ts";
import type { SessionId } from "../shapes.ts";
import { text } from "../texts.ts";

/**
 * The waits before the tries of a continuation after the first five, in milliseconds, in their order: each
 * from the saved failure of the try before or, where a crash left none, from the Host's start after it.
 */
export const laterWaits = [60_000, 180_000] as const;

const Continuation = Schema.Struct({
  cut: TurnId,
  cutAt: Schema.Int.annotate({ description: "In milliseconds since 1970." }),
  tasksEnded: Schema.Boolean.annotate({
    description: "Whether Background Tasks of the Session were cut with the Turn.",
  }),
  later: Schema.NullOr(Schema.Literals([0, 1])).annotate({
    description: "Which of `laterWaits` came before its one try; null for the first five.",
  }),
  turn: Schema.NullOr(TurnId).annotate({
    description:
      "The Turn of the try begun last, whose first Snapshot Git can hold though the Turn is not saved; null for none begun since the last of `laterWaits`, unless Git may still hold it.",
  }),
});
export type Continuation = typeof Continuation.Type;

export const continuationPieces = owedPieces("continueTurn", Continuation);

/** Removing the first Snapshot of a Turn that was never saved, by the Turn's id. */
export const unsavedSnapshotPieces = owedPieces(
  "removeUnsavedSnapshot",
  Schema.Struct({ turn: TurnId }),
);

/** What DM Bench hands the Harness to go on with the cut Turn, the same at every try. */
export const messageOf = ({ tasksEnded }: Pick<Continuation, "tasksEnded">): string =>
  tasksEnded
    ? `${text("harness.goOn")}\n\n${text("harness.goOn.tasksEnded")}`
    : text("harness.goOn");

/**
 * Takes the Session's continuation off the list, inside a transaction, and owes the removal of what its
 * last try can have left in Git, unless that is of the `saved` Turn.
 */
export const dropContinuation = Effect.fnUntraced(function* (
  owedWork: OwedWork["Service"],
  sessionId: SessionId,
  saved: TurnId | null = null,
) {
  for (const dropped of yield* owedWork.drop(sessionId, continuationPieces.name)) {
    const { turn } = yield* continuationPieces.decode(dropped);
    if (turn !== null && turn !== saved) {
      yield* owedWork.owe(sessionId, unsavedSnapshotPieces.owes({ turn }));
    }
  }
});

/** Owes a Session what the Host's start found is to go on there, in place of what was owed before. */
export const oweContinuationOf =
  (owedWork: OwedWork["Service"]): OwedAtTheStart["continuation"] =>
  (sessionId, toContinue) => {
    switch (toContinue._tag) {
      case "AsBefore":
        return Effect.void;
      case "None":
        return dropContinuation(owedWork, sessionId);
      case "Owed": {
        const { cutAt, tasksEnded, turn: cut } = toContinue.cut;
        const piece = continuationPieces.owes({ cut, cutAt, tasksEnded, later: null, turn: null });
        return Effect.andThen(
          dropContinuation(owedWork, sessionId),
          owedWork.owe(sessionId, piece),
        );
      }
    }
  };
