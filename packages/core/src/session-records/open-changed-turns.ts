import { Effect, PubSub, Stream } from "effect";

import { SessionNotFound } from "../shapes.ts";
import type { ChangedTurns, SessionChange, SessionId } from "../shapes.ts";
import { sameChangedTurns } from "./changed-turns.ts";

export type Published =
  | {
      readonly _tag: "Changed";
      readonly sessionId: SessionId;
      readonly change: SessionChange;
      readonly changedTurns: ChangedTurns | null;
    }
  | { readonly _tag: "Gone"; readonly sessionId: SessionId };

type Listed =
  | (Extract<Published, { readonly _tag: "Changed" }> & { readonly changedTurns: ChangedTurns })
  | Extract<Published, { readonly _tag: "Gone" }>;

interface ListedTurns {
  readonly listed: ChangedTurns;
  /** The number of the newest change the list holds. */
  readonly newestChange: number;
}

export const openingChangedTurns =
  (
    published: PubSub.PubSub<Published>,
    listedTurns: (sessionId: SessionId) => Effect.Effect<ListedTurns, SessionNotFound>,
  ) =>
  (sessionId: SessionId): Stream.Stream<ChangedTurns, SessionNotFound> =>
    Stream.unwrap(
      Effect.gen(function* () {
        const subscription = yield* PubSub.subscribe(published);
        const first = yield* listedTurns(sessionId);
        const later = Stream.fromSubscription(subscription).pipe(
          Stream.filter(
            (entry): entry is Listed =>
              entry.sessionId === sessionId &&
              (entry._tag === "Gone" ||
                (entry.changedTurns !== null && entry.change.number > first.newestChange)),
          ),
          Stream.mapEffect((entry) =>
            entry._tag === "Gone"
              ? Effect.fail(new SessionNotFound({ sessionId }))
              : Effect.succeed(entry.changedTurns),
          ),
        );
        return Stream.concat(Stream.succeed(first.listed), later).pipe(
          Stream.changesWith(sameChangedTurns),
        );
      }),
    );
