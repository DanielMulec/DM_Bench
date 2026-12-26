/**
 * Running a Turn: what the Harness Adapter reports is saved into the Session Record. Text
 * that streams is saved on a plain timer, every 400 milliseconds in which it changed, and
 * once more when its Session Item closes (ADR 0022); each save is one numbered change.
 */
import { Cause, Clock, Duration, Effect, Exit, Semaphore, Stream } from "effect";

import type {
  HarnessAdapter,
  HarnessReport,
  ItemReported,
  OptionsAnswer,
  TurnInput,
  TurnStart,
} from "./harness-contract.ts";
import { SessionRecords } from "./session-records.ts";
import type { ConversationWrite, ItemWrite, TurnWrite } from "./session-records.ts";
import type { SessionId, SessionItemId, StopReason, TurnEndReason, TurnUsage } from "./shapes.ts";

/** How often the text of a Turn's open Session Items is saved while it changes. */
const textSaveInterval = Duration.millis(400);

export interface TurnToRun {
  readonly sessionId: SessionId;
  readonly adapter: HarnessAdapter;
  readonly start: TurnStart;
  /** What the Turn takes while it runs, such as a stop, in the order it was handed over. */
  readonly inputs: Stream.Stream<TurnInput>;
  /** Takes what the Harness said at the Turn's start that it can be set to. */
  readonly optionsAnswered: (answer: OptionsAnswer) => Effect.Effect<void>;
  readonly turn: TurnWrite;
  readonly conversation: ConversationWrite;
  /** The user's message the Turn started with, as it was saved. */
  readonly message: ItemWrite;
  /** What follows once the Harness reports a plan approval closed with the user's Approve. */
  readonly planApproved: Effect.Effect<void>;
}

// Whether the report closes a plan approval with the user's Approve.
const approvesPlan = (report: ItemReported): boolean =>
  report.closing === "completed" &&
  report.content._tag === "HarnessRequest" &&
  report.content.request._tag === "PlanApproval" &&
  report.content.request.answer?._tag === "Approve";

interface TurnEnding {
  readonly reason: TurnEndReason;
  readonly message: string | null;
  readonly stopReason: StopReason | null;
  readonly usage: TurnUsage | null;
}

/**
 * Runs a Turn until the Harness ends it, saving what it reports. The Turn's end is saved as
 * soon as the Harness reports it; the Turn runs on until the Harness Adapter has stopped what
 * it ran. When the Turn is interrupted, as when the Host stops, what it reported is saved and
 * the Turn stays open, to be ended at the Host's next start.
 */
export const runTurn = Effect.fnUntraced(function* (run: TurnToRun) {
  const records = yield* SessionRecords;
  const items = new Map<SessionItemId, ItemWrite>([[run.message.id, run.message]]);
  const changedItems = new Set<SessionItemId>();
  let turn = run.turn;
  let conversation = run.conversation;
  let turnChanged = false;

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

  const changeConversation = (changed: Partial<ConversationWrite>) =>
    Effect.sync(() => {
      conversation = { ...conversation, ...changed };
      turnChanged = true;
    });

  // Ends the Turn: what is still open was cut short, and the end is saved with it.
  const end = Effect.fnUntraced(function* (ending: TurnEnding) {
    if (turn.end !== null) {
      return;
    }
    for (const item of items.values()) {
      if (item.closing === null) {
        yield* change({ ...item, closing: "interrupted" });
      }
    }
    const at = yield* Clock.currentTimeMillis;
    turn = {
      ...turn,
      end: { at, reason: ending.reason, message: ending.message, stopReason: ending.stopReason },
      usage: ending.usage,
    };
    turnChanged = true;
    yield* save;
  });

  const take = (report: HarnessReport): Effect.Effect<void> => {
    switch (report._tag) {
      case "OptionsAnswered":
        return run.optionsAnswered(report.answer);
      case "ConversationNamed":
        return Effect.andThen(changeConversation({ conversationId: report.conversationId }), save);
      case "ResumePositionMoved":
        return changeConversation({ resumeAt: report.position });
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
          subagent: report.subagent,
          content: report.content,
        };
        // A Harness Request is saved at once, since the Turn waits on its answer.
        if (report.closing === null && report.content._tag !== "HarnessRequest") {
          return change(item);
        }
        const saved = Effect.andThen(change(item), save);
        return approvesPlan(report) ? Effect.andThen(saved, run.planApproved) : saved;
      }
      case "TurnEnded":
        return end(report);
    }
  };

  const reported = yield* run.adapter.runTurn(run.start, run.inputs).pipe(
    Stream.takeUntil((report) => report._tag === "TurnEnded"),
    Stream.runForEach(take),
    Effect.raceFirst(Effect.forever(Effect.andThen(Effect.sleep(textSaveInterval), save))),
    Effect.onInterrupt(() => save),
    Effect.exit,
  );
  if (Exit.isFailure(reported) && Cause.hasInterruptsOnly(reported.cause)) {
    return yield* Effect.interrupt;
  }
  if (turn.end !== null) {
    return;
  }
  // The Turn failed without the Harness's own words: the message of a Turn's end is only
  // ever the Harness's, and what went wrong is logged for whoever looks into it.
  yield* Effect.logWarning(
    Exit.isFailure(reported)
      ? "The Harness Adapter failed."
      : "The Harness stopped without ending the Turn.",
    ...(Exit.isFailure(reported) ? [reported.cause] : []),
  );
  yield* end({ reason: "failed", message: null, stopReason: null, usage: null });
});
