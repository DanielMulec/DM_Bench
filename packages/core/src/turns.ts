/**
 * Recording a Turn: what the Harness Adapter reports of it is saved into the Session Record,
 * and so is a further message the user sends into it. Text that streams is saved when the
 * stream it runs on asks (ADR 0022), and once more when its Session Item closes; each save is
 * one numbered change.
 */
import { Clock, Effect, Exit, Option, Semaphore } from "effect";
import { randomUUID } from "node:crypto";

import type { ItemReported, OptionsAnswer, TurnReport } from "./harness-contract.ts";
import { SessionRecords } from "./session-records.ts";
import { secondIsWorthTrying, Snapshots } from "./snapshots.ts";
import type { TurnSide } from "./snapshots.ts";
import type {
  ConversationWrite,
  ItemIdTaken,
  ItemWrite,
  TurnWrite,
} from "./session-records/changes.ts";
import { HarnessStarted, TurnSnapshots, TurnUsage } from "./shapes.ts";
import type {
  ItemClosing,
  SessionId,
  SessionItemId,
  StopReason,
  TurnEndReason,
  TurnId,
} from "./shapes.ts";

export interface TurnToRecord {
  readonly sessionId: SessionId;
  /** The folder the Harness works in, of which the Turn's Snapshots are captured. */
  readonly workingFolder: string;
  /** Takes what the Harness said at the Turn's start that it can be set to. */
  readonly optionsAnswered: (answer: OptionsAnswer) => Effect.Effect<void>;
  readonly turn: TurnWrite;
  readonly conversation: ConversationWrite;
  /** The user's message the Turn started with, as it was saved; null for a Turn the Harness started. */
  readonly message: ItemWrite | null;
  /** What follows once the Harness reports a plan approval closed with the user's Approve. */
  readonly planApproved: Effect.Effect<void>;
}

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

const usageOfBothEnds = (before: TurnUsage | null, after: TurnUsage | null): TurnUsage | null =>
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
  readonly id: TurnId;
  /**
   * Saves what the Harness reported of the Turn. A Session Item is saved at once when it
   * closes, and a Harness Request also when it opens, since the Turn waits on its answer. A
   * resume position in a conversation other than the one the Turn resumed starts a new Harness
   * Conversation of the Session, which the Turn runs on from then on, so that the Turns before
   * keep theirs. The Turn's end is saved as soon as the Harness reports it, and closes every
   * Session Item of it still open as interrupted, apart from a Background Task and the Session
   * Items of an open Background Task's subagent, which stay open and are still taken after the
   * end. A Background Task that closes closes its subagent's Session Items still open as
   * interrupted.
   *
   * An end that completed the Harness's work while a message sent into the Turn is untaken is
   * held up, as the Harness takes that message next; the end after it counts the usage of both:
   * the figures of both, the Models of either, and other tokens unknown where either does not
   * know them; where only one of the two reports usage, its usage.
   *
   * After the Host's stop reached the Turn, an end the Harness reports as interrupted is no end
   * of the Turn's: what the Harness reported is saved with the usage it reported, and the Turn
   * stays open, to be ended as cut at the Host's next start.
   */
  readonly take: (report: TurnReport) => Effect.Effect<void>;
  /** Saves what changed of the Turn and its Session Items since the last save. */
  readonly save: Effect.Effect<void>;
  /** Whether the Turn has ended: its end is taken, and saved or being saved. */
  readonly ended: () => boolean;
  /** Whether the Host's stop cut the Turn, which stays open for the Host's next start. */
  readonly cutByHost: () => boolean;
  /** The Harness Conversation the Turn runs on, as it stands. */
  readonly conversation: () => ConversationWrite;
  /**
   * Ends the Turn once its stream ended before the Turn's end, as `reported` says. When the
   * Harness Adapter stopped reporting without failing, the Turn ends at an end it held up, and
   * the message never taken closes as interrupted; else it ends as failed with no message,
   * since the message of a Turn's end is only ever the Harness's, and what went wrong is
   * logged. After the Host's stop reached it, what it reported is saved and the Turn stays
   * open, as when the stream was interrupted.
   */
  readonly afterTheHarness: (reported: Exit.Exit<void>) => Effect.Effect<void>;
  /**
   * Saves a further message of the user's open as a Session Item of the Turn, after what the
   * Turn reported before it, unless the Turn has ended or a Harness Request of it waits for
   * its answer: then it saves nothing. A message that is saved holds the Turn's end up until
   * the Harness took it, unless the Turn ends otherwise than completed; it closes as completed
   * once the Harness took it, and as interrupted when the Turn ended first.
   */
  readonly saveMessage: (message: ItemWrite) => Effect.Effect<MessageTaking, ItemIdTaken>;
  /**
   * Hands the Turn the Host's stop with `handTheStop`, unless the Turn's end is saved already,
   * as while its Harness Adapter stops what it ran, in one step with that check. The end the
   * Harness reports as interrupted then is no end of the Turn's: what the Harness reports
   * until then is saved, the place to resume its Harness Conversation at among it, and the
   * Turn stays open, to be ended as cut at the Host's next start, as a Turn the stop did not
   * reach in time is. Any other end the Harness reports is the Turn's own.
   */
  readonly stopForHost: (handTheStop: Effect.Effect<void>) => Effect.Effect<void>;
  /**
   * Closes the Turn's Background Tasks that are still open as cancelled, with their subagents'
   * Session Items still open, and saves them, as when the stream they ran on has ended. A Turn's
   * end leaves them open.
   */
  readonly closeTasks: Effect.Effect<void>;
  /**
   * Captures the Turn's first Snapshot, or why it has none, to be saved with the Turn's next
   * save, once `after` is done, which it waits for within the first Snapshot's limit. It runs
   * before the Turn's message is handed to the Harness. A Snapshot of a Turn that is gone, as
   * its Session was deleted, keeps no ref.
   */
  readonly captureBefore: (after: Effect.Effect<void>) => Effect.Effect<void>;
  /**
   * Once the Turn's end is saved, captures its second Snapshot and works out its list of
   * changes, and saves both, uninterruptibly; once only. It captures nothing for a Turn the
   * Host cut, which gets its second Snapshot at the Host's next start, nor for one whose first
   * capture found no repository or no Git.
   */
  readonly captureAfter: Effect.Effect<void>;
}

const isTask = (item: ItemWrite) => item.content._tag === "BackgroundTask";

const toolCallOfTask = (item: ItemWrite): SessionItemId | null =>
  item.content._tag === "BackgroundTask" ? item.content.toolCall : null;

const isWorkOfSubagentStartedBy = (
  calls: ReadonlySet<SessionItemId>,
  item: ItemWrite,
  items: ReadonlyMap<SessionItemId, ItemWrite>,
): boolean => {
  const passed = new Set<SessionItemId>();
  for (let subagent = item.subagent; subagent !== null;) {
    if (calls.has(subagent.id)) {
      return true;
    }
    if (passed.has(subagent.id)) {
      return false;
    }
    passed.add(subagent.id);
    subagent = items.get(subagent.id)?.subagent ?? null;
  }
  return false;
};

/** Starts recording a Turn, from the moment its message is saved. */
export const startTurn = Effect.fnUntraced(function* (run: TurnToRecord) {
  const records = yield* SessionRecords;
  const snapshots = yield* Snapshots;
  const items = new Map<SessionItemId, ItemWrite>(
    run.message === null ? [] : [[run.message.id, run.message]],
  );
  const changedItems = new Set<SessionItemId>();
  let turn = run.turn;
  let conversation = run.conversation;
  let turnChanged = false;
  let heldEnd: TurnEnding | null = null;
  let hostStopping = false;
  let cutByHost = false;

  const saving = yield* Semaphore.make(1);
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

  const moveResumePosition = (conversationId: string, position: string) =>
    Effect.sync(() => {
      conversation =
        conversation.conversationId === null || conversation.conversationId === conversationId
          ? { ...conversation, conversationId, resumeAt: position }
          : { id: randomUUID(), harness: conversation.harness, conversationId, resumeAt: position };
      turn = { ...turn, conversation: conversation.id };
      turnChanged = true;
    });

  const messageUntaken = () =>
    [...items.values()].some(
      (item) => item.content._tag === "UserMessage" && item.closing === null,
    );

  const closeOpen = (closing: ItemClosing, closes: (item: ItemWrite) => boolean) => {
    for (const item of items.values()) {
      if (item.closing === null && closes(item)) {
        items.set(item.id, { ...item, closing });
        changedItems.add(item.id);
      }
    }
  };

  const openTaskCalls = (): ReadonlySet<SessionItemId> =>
    new Set(
      [...items.values()].flatMap((item) => {
        const call = item.closing === null ? toolCallOfTask(item) : null;
        return call === null ? [] : [call];
      }),
    );

  const closeTurn = (ending: TurnEnding, at: number) => {
    const tasksGoOn = openTaskCalls();
    closeOpen(
      "interrupted",
      (item) => !isTask(item) && !isWorkOfSubagentStartedBy(tasksGoOn, item, items),
    );
    turn = {
      ...turn,
      end: { at, reason: ending.reason, message: ending.message, stopReason: ending.stopReason },
      usage: ending.usage,
    };
    turnChanged = true;
  };

  const end = Effect.fnUntraced(function* (reported: TurnEnding, mayHold = true) {
    const at = yield* Clock.currentTimeMillis;
    yield* saving.withPermit(
      Effect.suspend(() => {
        if (turn.end !== null) {
          return Effect.void;
        }
        if (hostStopping && reported.reason === "interrupted") {
          cutByHost = true;
          const usage = usageOfBothEnds(heldEnd?.usage ?? null, reported.usage);
          if (usage !== null) {
            turn = { ...turn, usage };
            turnChanged = true;
          }
          return saveChanged;
        }
        const ending = {
          ...reported,
          usage: usageOfBothEnds(heldEnd?.usage ?? null, reported.usage),
        };
        if (mayHold && ending.reason === "completed" && messageUntaken()) {
          heldEnd = ending;
          return Effect.void;
        }
        closeTurn(ending, at);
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

  const closedWithItsSubagent = (task: ItemWrite) =>
    saving.withPermit(
      Effect.uninterruptible(
        Effect.suspend(() => {
          const call = toolCallOfTask(task);
          const ended = new Set(call === null ? [] : [call]);
          closeOpen("interrupted", (open) => isWorkOfSubagentStartedBy(ended, open, items));
          items.set(task.id, task);
          changedItems.add(task.id);
          return saveChanged;
        }),
      ),
    );

  const takeItem = (report: ItemReported): Effect.Effect<void> => {
    const item = {
      id: report.id,
      rawId: report.rawId,
      turnId: turn.id,
      closing: report.closing,
      subagent: report.subagent,
      content: report.content,
    };
    if (report.closing === null && report.content._tag !== "HarnessRequest") {
      return change(item);
    }
    if (report.closing !== null && toolCallOfTask(item) !== null) {
      return closedWithItsSubagent(item);
    }
    const saved = Effect.andThen(change(item), save);
    return approvesPlan(report) ? Effect.andThen(saved, run.planApproved) : saved;
  };

  const openedBy = (task: SessionItemId) =>
    Effect.sync(() => {
      if (turn.harnessStarted !== null && turn.harnessStarted.task !== task) {
        turn = { ...turn, harnessStarted: new HarnessStarted({ task }) };
        turnChanged = true;
      }
    });

  const take = (report: TurnReport): Effect.Effect<void> => {
    switch (report._tag) {
      case "OptionsAnswered":
        return run.optionsAnswered(report.answer);
      case "ResumePositionMoved":
        return Effect.andThen(moveResumePosition(report.conversationId, report.position), save);
      case "MessageTaken": {
        const message = items.get(report.id);
        if (message === undefined) {
          return Effect.void;
        }
        const taken = change({ ...message, rawId: report.rawId, closing: "completed" });
        return message.closing === null ? Effect.andThen(taken, save) : taken;
      }
      case "ItemReported":
        return takeItem(report);
      case "TurnOpenedBy":
        return Effect.andThen(openedBy(report.task), save);
      case "TurnEnded":
        return end(report);
    }
  };

  const afterTheHarness = (reported: Exit.Exit<void>): Effect.Effect<void> => {
    if (hostStopping) {
      return Exit.isFailure(reported)
        ? Effect.andThen(
            Effect.logWarning("The Harness Adapter failed as the Host stopped.", reported.cause),
            save,
          )
        : save;
    }
    if (heldEnd !== null && Exit.isSuccess(reported)) {
      return end({ ...heldEnd, usage: null }, false);
    }
    return Effect.andThen(
      Exit.isFailure(reported)
        ? Effect.logWarning("The Harness Adapter failed.", reported.cause)
        : Effect.logWarning("The Harness stopped without ending the Turn."),
      end({ reason: "failed", message: null, stopReason: null, usage: null }),
    );
  };

  const placeOf = (side: TurnSide) => ({
    folder: run.workingFolder,
    sessionId: run.sessionId,
    turnId: turn.id,
    side,
  });

  const turnHere = Effect.map(
    Effect.suspend(() => records.turn(run.sessionId, turn.id)),
    Option.isSome,
  );

  const captureBefore = (after: Effect.Effect<void>) =>
    Effect.flatMap(snapshots.capture(placeOf("before"), turnHere, after), (taken) =>
      saving.withPermit(
        Effect.sync(() => {
          if (Option.isSome(taken)) {
            turn = { ...turn, snapshots: new TurnSnapshots({ before: taken.value, after: null }) };
            turnChanged = true;
          }
        }),
      ),
    );

  let afterBegun = false;
  const captureAfter = Effect.uninterruptible(
    Effect.gen(function* () {
      const before = turn.snapshots?.before;
      if (afterBegun || !secondIsWorthTrying(before) || turn.end === null || cutByHost) {
        return;
      }
      afterBegun = true;
      const taken = yield* snapshots.capture(placeOf("after"), turnHere);
      if (Option.isNone(taken)) {
        return;
      }
      const after = taken.value;
      const changes =
        after._tag === "SnapshotTaken" && before._tag === "SnapshotTaken"
          ? Option.getOrNull(yield* snapshots.changesBetween(run.workingFolder, before, after))
          : null;
      yield* saving.withPermit(
        Effect.suspend(() => {
          turn = { ...turn, snapshots: new TurnSnapshots({ before, after }), changes };
          turnChanged = true;
          return saveChanged;
        }),
      );
    }),
  );

  const closeTasks = saving.withPermit(
    Effect.suspend(() => {
      const cut = openTaskCalls();
      closeOpen("cancelled", (item) => isTask(item) || isWorkOfSubagentStartedBy(cut, item, items));
      return saveChanged;
    }),
  );

  const stopForHost = (handTheStop: Effect.Effect<void>) =>
    saving.withPermit(
      Effect.suspend(() => {
        if (turn.end !== null) {
          return Effect.void;
        }
        hostStopping = true;
        return handTheStop;
      }),
    );

  return {
    id: run.turn.id,
    take,
    save,
    ended: () => turn.end !== null,
    cutByHost: () => cutByHost,
    conversation: () => conversation,
    afterTheHarness,
    saveMessage,
    stopForHost,
    closeTasks,
    captureBefore,
    captureAfter,
  } satisfies StartedTurn;
});
