/**
 * Running a Turn: what the Harness Adapter reports is saved into the Session Record. Text
 * that streams is saved on a plain timer, every 400 milliseconds in which it changed, and
 * once more when its Session Item closes (ADR 0022); each save is one numbered change.
 */
import { Cause, Clock, Duration, Effect, Exit, Semaphore, Stream } from "effect";

import type { HarnessAdapter, HarnessReport, TurnStart } from "./harness-contract.ts";
import { SessionRecords } from "./session-records.ts";
import type { ConversationWrite, ItemWrite, TurnWrite } from "./session-records.ts";
import type { SessionId, SessionItemId, TurnEndReason } from "./shapes.ts";

/** How often the text of a Turn's open Session Items is saved while it changes. */
export const textSaveInterval = Duration.millis(400);

export interface TurnToRun {
  readonly sessionId: SessionId;
  readonly adapter: HarnessAdapter;
  readonly start: TurnStart;
  readonly turn: TurnWrite;
  readonly conversation: ConversationWrite;
  /** The user's message the Turn started with, as it was saved. */
  readonly message: ItemWrite;
}

interface TurnEnding {
  readonly reason: TurnEndReason;
  readonly message: string | null;
}

/** Runs a Turn until the Harness ends it, saving what it reports. */
export const runTurn = Effect.fnUntraced(function* (run: TurnToRun) {
  const records = yield* SessionRecords;
  const items = new Map<SessionItemId, ItemWrite>([[run.message.id, run.message]]);
  const changedItems = new Set<SessionItemId>();
  let turn = run.turn;
  let conversation = run.conversation;
  let turnChanged = false;
  let ending: TurnEnding | undefined;

  const saving = yield* Semaphore.make(1);
  // Saves what changed since the last save, as one change of the Session. Once what changed
  // is taken, it is saved to the end, also when the Turn's end interrupts the timer.
  const save = saving.withPermit(
    Effect.uninterruptible(
      Effect.suspend(() => {
        const changed = [...changedItems].flatMap((id) => items.get(id) ?? []);
        const withTurn = turnChanged;
        changedItems.clear();
        turnChanged = false;
        if (changed.length === 0 && !withTurn) {
          return Effect.void;
        }
        return records
          .save(run.sessionId, {
            items: changed,
            ...(withTurn ? { turns: [turn], conversations: [conversation] } : null),
          })
          .pipe(Effect.asVoid, Effect.orDie);
      }),
    ),
  );

  const change = (item: ItemWrite) =>
    Effect.sync(() => {
      items.set(item.id, item);
      changedItems.add(item.id);
    });

  const take = (report: HarnessReport): Effect.Effect<void> => {
    switch (report._tag) {
      case "ConversationNamed":
        return Effect.andThen(
          Effect.sync(() => {
            conversation = { ...conversation, conversationId: report.conversationId };
            turnChanged = true;
          }),
          save,
        );
      case "MessageTaken": {
        const message = items.get(report.id);
        return message === undefined ? Effect.void : change({ ...message, rawId: report.rawId });
      }
      case "ItemReported": {
        const item = {
          id: report.id,
          rawId: report.rawId,
          turnId: turn.id,
          closing: report.closing,
          content: report.content,
        };
        return report.closing === null ? change(item) : Effect.andThen(change(item), save);
      }
      case "TurnEnded":
        return Effect.sync(() => {
          ending = { reason: report.reason, message: report.message };
        });
    }
  };

  const reported = yield* run.adapter.runTurn(run.start).pipe(
    Stream.takeUntil((report) => report._tag === "TurnEnded"),
    Stream.runForEach(take),
    Effect.raceFirst(Effect.forever(Effect.andThen(Effect.sleep(textSaveInterval), save))),
    Effect.exit,
  );
  if (Exit.isFailure(reported) && Cause.hasInterruptsOnly(reported.cause)) {
    return yield* Effect.interrupt;
  }
  const end: TurnEnding = Exit.isFailure(reported)
    ? { reason: "failed", message: `The Harness Adapter failed: ${Cause.pretty(reported.cause)}` }
    : (ending ?? { reason: "failed", message: "The Harness stopped without ending the Turn." });
  // What is still open when the Turn ends was cut short.
  for (const item of items.values()) {
    if (item.closing === null) {
      yield* change({ ...item, closing: "interrupted" });
    }
  }
  const at = yield* Clock.currentTimeMillis;
  turn = { ...turn, end: { at, ...end } };
  turnChanged = true;
  yield* save;
});
