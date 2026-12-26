/**
 * Running a Turn: what the Harness Adapter reports is saved into the Session Record, and so is
 * a further message the user sends into it. Text that streams is saved on a plain timer, every
 * 400 milliseconds in which it changed, and once more when its Session Item closes (ADR 0022);
 * each save is one numbered change.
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
import type { ConversationWrite, ItemIdTaken, ItemWrite, TurnWrite } from "./session-records.ts";
import { TurnUsage } from "./shapes.ts";
import type { SessionId, SessionItemId, StopReason, TurnEndReason } from "./shapes.ts";

/** How often the text of a Turn's open Session Items is saved while it changes. */
const textSaveInterval = Duration.millis(400);

export interface TurnToRun {
  readonly sessionId: SessionId;
  readonly adapter: HarnessAdapter;
  readonly start: TurnStart;
  /**
   * What the Turn takes while it runs, such as a stop or a further message, in the order it
   * was handed over; a further message once `takeMessage` saved it.
   */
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
 * The usage totals of a Turn over two ends the Harness reported, as when it took a message
 * sent into the Turn after it had ended its work once: the figures of both, and the Models of
 * either; unknown where either does not know.
 */
const combinedUsage = (before: TurnUsage | null, after: TurnUsage | null): TurnUsage | null =>
  before === null || after === null
    ? (after ?? before)
    : new TurnUsage({
        inputTokens: before.inputTokens + after.inputTokens,
        outputTokens: before.outputTokens + after.outputTokens,
        cacheReadTokens: before.cacheReadTokens + after.cacheReadTokens,
        cacheWriteTokens: before.cacheWriteTokens + after.cacheWriteTokens,
        models: [...new Set([...before.models, ...after.models])],
        otherTokens:
          before.otherTokens === null || after.otherTokens === null
            ? null
            : before.otherTokens + after.otherTokens,
      });

/**
 * What saving a further message into a Turn came to: saved open in it, or nothing saved,
 * because the Turn has ended or a Harness Request of it waits for its answer.
 */
export type MessageTaking = "saved" | "turnEnded" | "requestOpen";

/** A Turn that DM Bench started, from the moment its message is saved. */
export interface StartedTurn {
  /**
   * Runs the Turn until the Harness ends it, saving what it reports. The Turn's end is saved
   * as soon as the Harness reports it; the Turn runs on until the Harness Adapter has stopped
   * what it ran. When the Turn is interrupted, as when the Host stops, what it reported is
   * saved and the Turn stays open, to be ended at the Host's next start.
   */
  readonly run: Effect.Effect<void>;
  /**
   * Saves a further message of the user's open as a Session Item of the Turn, after what the
   * Turn reported before it, unless the Turn has ended or a Harness Request of it waits for
   * its answer: then it saves nothing. A message that is saved holds the Turn's end up until
   * the Harness took it, unless the Turn ends otherwise than completed; it closes as completed
   * once the Harness took it, and as interrupted when the Turn ended first.
   */
  readonly saveMessage: (message: ItemWrite) => Effect.Effect<MessageTaking, ItemIdTaken>;
}

/** Starts a Turn: what it holds, from the moment its message is saved, and how it runs. */
export const startTurn = Effect.fnUntraced(function* (run: TurnToRun) {
  const records = yield* SessionRecords;
  const items = new Map<SessionItemId, ItemWrite>([[run.message.id, run.message]]);
  const changedItems = new Set<SessionItemId>();
  let turn = run.turn;
  let conversation = run.conversation;
  let turnChanged = false;
  // The end the Harness reported while a message sent into the Turn was still untaken, which
  // the Harness takes next: its usage counts into the Turn's end.
  let heldEnd: TurnEnding | null = null;

  const saving = yield* Semaphore.make(1);
  // Saves what changed since the last save, as one change of the Session, under the permit of
  // `saving`. Once what changed is taken, it is saved to the end, also when the Turn's end
  // interrupts the timer.
  const saveChanged = Effect.uninterruptible(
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
  );
  const save = saving.withPermit(saveChanged);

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

  // Whether a message sent into the Turn is still untaken.
  const messageUntaken = () =>
    [...items.values()].some(
      (item) => item.content._tag === "UserMessage" && item.closing === null,
    );

  // Ends the Turn at an end the Harness reported: what is still open was cut short, and the
  // end is saved with it, with the usage of an end held up before. An end that completed the
  // Harness's work while a message sent into the Turn is untaken is held up instead, as the
  // Harness takes that message next, unless `mayHold` is false. Under the permit of `saving`,
  // so that no message is saved into the Turn as it ends.
  const end = Effect.fnUntraced(function* (reported: TurnEnding, mayHold = true) {
    const at = yield* Clock.currentTimeMillis;
    yield* saving.withPermit(
      Effect.suspend(() => {
        if (turn.end !== null) {
          return Effect.void;
        }
        const ending = {
          ...reported,
          usage: combinedUsage(heldEnd?.usage ?? null, reported.usage),
        };
        if (mayHold && ending.reason === "completed" && messageUntaken()) {
          heldEnd = ending;
          return Effect.void;
        }
        for (const item of items.values()) {
          if (item.closing === null) {
            items.set(item.id, { ...item, closing: "interrupted" });
            changedItems.add(item.id);
          }
        }
        turn = {
          ...turn,
          end: {
            at,
            reason: ending.reason,
            message: ending.message,
            stopReason: ending.stopReason,
          },
          usage: ending.usage,
        };
        turnChanged = true;
        return saveChanged;
      }),
    );
  });

  const requestOpen = () =>
    [...items.values()].some(
      (item) => item.content._tag === "HarnessRequest" && item.closing === null,
    );

  const saveMessage = (message: ItemWrite): Effect.Effect<MessageTaking, ItemIdTaken> =>
    saving.withPermit(
      Effect.uninterruptible(
        Effect.suspend(() => {
          if (turn.end !== null) {
            return Effect.succeed("turnEnded" as const);
          }
          if (requestOpen()) {
            return Effect.succeed("requestOpen" as const);
          }
          return saveChanged.pipe(
            Effect.andThen(records.save(run.sessionId, { newItems: [message] })),
            Effect.andThen(
              Effect.sync(() => {
                items.set(message.id, message);
                return "saved" as const;
              }),
            ),
          );
        }),
      ),
    );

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
        if (message === undefined) {
          return Effect.void;
        }
        // A message sent into the Turn closes once the Harness took it, and is saved at once.
        const taken = change({ ...message, rawId: report.rawId, closing: "completed" });
        return message.closing === null ? Effect.andThen(taken, save) : taken;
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

  const runIt = Effect.gen(function* () {
    const reported = yield* run.adapter.runTurn(run.start, run.inputs).pipe(
      Stream.mapEffect(take),
      Stream.takeUntil(() => turn.end !== null),
      Stream.runDrain,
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
    // The Harness stopped after an end that a message it never took held up: the Turn ends
    // there, and the message closes as interrupted.
    if (heldEnd !== null && Exit.isSuccess(reported)) {
      return yield* end({ ...heldEnd, usage: null }, false);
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

  return { run: runIt, saveMessage } satisfies StartedTurn;
});
