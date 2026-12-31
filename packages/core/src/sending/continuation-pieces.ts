import { Effect, Schema } from "effect";

import { owedPieces } from "../owed-work/kinds.ts";
import type { OwedWork } from "../owed-work.ts";
import type { OwedAtTheStart } from "../session-records/sorting-out.ts";
import { TurnId } from "../shapes.ts";
import { text } from "../texts.ts";

/** The waits before the tries of a continuation after the first five, in milliseconds, in their order. */
export const laterWaits = [60_000, 180_000] as const;

const Continuation = Schema.Struct({
  cut: TurnId,
  cutAt: Schema.Int.annotate({ description: "In milliseconds since 1970." }),
  tasksEnded: Schema.Boolean.annotate({
    description: "Whether Background Tasks of the Session were cut with the Turn.",
  }),
  later: Schema.NullOr(
    Schema.Struct({
      wait: Schema.Literals([0, 1]).annotate({ description: "Which of `laterWaits` it waits." }),
      until: Schema.Int.annotate({
        description: "When that wait is over, in milliseconds on Effect's clock.",
      }),
    }),
  ).annotate({ description: "Null for the first five tries, which the list of owed work times." }),
});
export type Continuation = typeof Continuation.Type;

export const continuationPieces = owedPieces("continueTurn", Continuation);

/** What DM Bench hands the Harness to go on with the cut Turn, the same at every try. */
export const messageOf = ({ tasksEnded }: Pick<Continuation, "tasksEnded">): string =>
  tasksEnded
    ? `${text("harness.goOn")}\n\n${text("harness.goOn.tasksEnded")}`
    : text("harness.goOn");

/** Owes a Session what the Host's start found is to go on there, in place of what was owed before. */
export const oweContinuationOf =
  (owedWork: OwedWork["Service"]): OwedAtTheStart["continuation"] =>
  (sessionId, toContinue) => {
    switch (toContinue._tag) {
      case "AsBefore":
        return Effect.void;
      case "None":
        return owedWork.drop(sessionId, continuationPieces.name);
      case "Owed": {
        const { cutAt, tasksEnded, turn } = toContinue.cut;
        const piece = continuationPieces.owes({ cut: turn, cutAt, tasksEnded, later: null });
        return Effect.andThen(
          owedWork.drop(sessionId, continuationPieces.name),
          owedWork.owe(sessionId, piece),
        );
      }
    }
  };
