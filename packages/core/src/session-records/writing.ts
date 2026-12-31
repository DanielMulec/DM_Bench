import { Effect, Option } from "effect";

import type { Database } from "../database/database.ts";
import { SessionItemId } from "../shapes.ts";
import type { SessionChange, SessionId } from "../shapes.ts";
import { ItemIdTaken } from "./changes.ts";
import type { Changes } from "./changes.ts";
import type { cutTurnStatements } from "./cut-turns.ts";
import { handOverStatements } from "./hand-overs.ts";
import type { queueStatements } from "./queue.ts";
import { rowChangeOf } from "./statements.ts";
import type { RecordStatements } from "./statements.ts";

interface Written {
  readonly change: SessionChange;
  /** The title the changes gave the Session from the first message they hold, or null for none. */
  readonly firstTitle: string | null;
}

/**
 * Writes the changes of one save as the Session's next change; none for a Session that is gone, and
 * where they are of the queue alone and leave it as it was. Run inside the save's transaction.
 */
export const writingOf = (
  sql: Database["Service"],
  statements: RecordStatements,
  queue: ReturnType<typeof queueStatements>,
  cutTurns: Pick<ReturnType<typeof cutTurnStatements>, "countCrashesInARowAnew">,
) => {
  const handOvers = handOverStatements(sql);

  const countCrashesAnewWhereTheRowEnds = Effect.fnUntraced(function* (
    sessionId: SessionId,
    { newItems = [], queue: queueChanges = [], turns = [] }: Changes,
  ) {
    const completed = turns.filter(({ end }) => end?.reason === "completed");
    if (
      newItems.some(({ content }) => content._tag === "UserMessage") ||
      queueChanges.some(({ _tag }) => _tag === "AddedLast") ||
      (yield* statements.endsATurn(sessionId, completed))
    ) {
      yield* cutTurns.countCrashesInARowAnew(sessionId);
    }
  });

  return Effect.fnUntraced(function* (sessionId: SessionId, changes: Changes) {
    if (!(yield* statements.sessionHere(sessionId))) {
      return Option.none<Written>();
    }
    const { confirmed = [], conversations = [], newItems = [], turns = [] } = changes;
    const items = [...newItems, ...(changes.items ?? [])];
    const queued = (changes.queue ?? []).flatMap((change) =>
      change._tag === "AddedLast" ? [SessionItemId.make(change.message.id)] : [],
    );
    for (const id of [...newItems.map((item) => item.id), ...queued]) {
      if (Option.isSome(yield* statements.itemExists({ sessionId, id }))) {
        return yield* new ItemIdTaken({ id });
      }
    }
    yield* countCrashesAnewWhereTheRowEnds(sessionId, changes);
    const rowChange = yield* rowChangeOf(
      newItems,
      queued.length > 0 || (yield* statements.endsATurn(sessionId, turns)),
    );
    yield* Effect.forEach(conversations, (conversation) =>
      statements.writeConversation(sessionId, conversation),
    );
    yield* Effect.forEach(turns, (turn) => statements.writeTurn(sessionId, turn));
    const stopping =
      changes.stopping === undefined
        ? []
        : yield* statements.markStopping(sessionId, changes.stopping);
    yield* Effect.forEach(items, (item) => statements.writeItem(sessionId, item));
    yield* handOvers.unmarked(sessionId, newItems, changes.sentWith);
    yield* handOvers.confirmed(sessionId, confirmed);
    const queueNow = yield* queue.writeAndReadIfChanged(sessionId, changes.queue ?? []);
    const ofTheQueueAlone =
      changes.queue !== undefined &&
      items.length + turns.length + stopping.length + conversations.length === 0;
    if (ofTheQueueAlone && queueNow === null) {
      return Option.none<Written>();
    }
    const firstTitle = yield* statements.writeRow(sessionId, rowChange);
    const change = yield* statements.nextChange(
      sessionId,
      items.map((item) => item.id),
      [...turns.map((turn) => turn.id), ...stopping],
      queueNow,
    );
    return Option.some<Written>({ change, firstTitle });
  });
};
