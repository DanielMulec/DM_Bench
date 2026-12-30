/**
 * Recording a Turn: what the Harness Adapter reports of it, and a further message the user sends
 * into it, is saved into the Session Record. Streamed text is saved when its stream asks (ADR 0022)
 * and once more when its Session Item closes; each save is one numbered change.
 */
import { Clock, Effect, Exit, Option, Predicate, Semaphore } from "effect";
import { randomUUID } from "node:crypto";

import type { ItemReported, TurnReport } from "./harness-contract.ts";
import { SessionRecords } from "./session-records.ts";
import type { SavedBeside } from "./session-records.ts";
import { secondIsWorthTrying, Snapshots } from "./snapshots.ts";
import type { TurnSide } from "./snapshots.ts";
import type {
  ConversationWrite,
  ItemIdTaken,
  ItemWrite,
  TurnWrite,
} from "./session-records/changes.ts";
import { HarnessStarted, TurnSnapshots } from "./shapes.ts";
import {
  isOpenRequest,
  isTaskOrItsWork,
  isUntakenBut,
  isWorkOfSubagentStartedBy,
  toolCallOfTask,
} from "./turn-items.ts";
import { usageOfBothEnds } from "./turn-usage.ts";
import type {
  AnswerRefused,
  ItemClosing,
  PermissionMode,
  SessionId,
  SessionItemId,
  StopReason,
  TurnEndReason,
  TurnId,
  TurnUsage,
} from "./shapes.ts";

/** How DM Bench closes a Background Task left open: interrupted by the user's stop, else cancelled. */
export type TaskClosing = Extract<ItemClosing, "interrupted" | "cancelled">;

export interface TurnToRecord {
  readonly sessionId: SessionId;
  readonly workingFolder: string;
  readonly turn: TurnWrite;
  readonly conversation: ConversationWrite;
  /** The message the Turn started with, as saved; null for a Turn the Harness started. */
  readonly message: ItemWrite | null;
}

interface TurnEnding {
  readonly reason: TurnEndReason;
  readonly message: string | null;
  readonly stopReason: StopReason | null;
  readonly usage: TurnUsage | null;
}

/**
 * What saving a further message into a Turn came to; a saved one has the title it gave the
 * Session as its first message with words.
 */
export type MessageTaking =
  | { readonly _tag: "saved"; readonly firstTitle: string | null }
  | { readonly _tag: "turnEnded" }
  | { readonly _tag: "requestOpen"; readonly itemId: SessionItemId }
  | { readonly _tag: "permissionModeChanged" };

/** A Turn that DM Bench started, from the moment its message is saved. */
export interface StartedTurn {
  readonly id: TurnId;
  /**
   * Saves what the Harness reported of the Turn; its end closes its open Session Items as
   * interrupted, apart from Background Tasks and their subagents' items. A resume position in
   * another conversation starts a new Harness Conversation, so that the Turns before keep theirs.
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
   * Ends the Turn once its stream ended before the Turn's end, as `reported` says: at an end it
   * held up when the Harness Adapter stopped without failing, else as failed with no message,
   * since only the Harness writes an end's message. After the Host's stop it stays open.
   */
  readonly afterTheHarness: (reported: Exit.Exit<void>) => Effect.Effect<void>;
  /**
   * Saves a further message open in the Turn, with `keep`, unless it has ended, a Harness Request of
   * it waits, or it runs in another mode than `permissionMode`. A saved one holds a completed end up
   * until the Harness took it, then closes as completed, or as interrupted if the Turn ended first.
   */
  readonly saveMessage: (
    message: ItemWrite,
    permissionMode: PermissionMode,
    keep: Effect.Effect<void>,
  ) => Effect.Effect<MessageTaking, ItemIdTaken>;
  /** The Permission Mode the Turn runs in, as last known; null while it is not known. */
  readonly permissionMode: () => PermissionMode | null;
  /** Saves the Permission Mode the Turn runs in from now on; a failure leaves it in the one it had. */
  readonly runsIn: (permissionMode: PermissionMode) => Effect.Effect<void>;
  /**
   * Saves that the Turn's Permission Mode is not known from now on, where `admits` says yes, and
   * `keep` in either case, all in one transaction in that order; whether it was admitted. A failure
   * of any leaves the Turn in the mode it had.
   */
  readonly losesItsMode: (
    admits: Effect.Effect<boolean, AnswerRefused>,
    keep: Effect.Effect<void>,
  ) => Effect.Effect<boolean, AnswerRefused>;
  /**
   * Hands the Turn the Host's stop with `handTheStop`, in one step with the check that its end is
   * not saved yet. The interrupted end that follows is no end of the Turn's: what the Harness
   * reports is saved and the Turn stays open, to be ended as cut at the Host's next start.
   */
  readonly stopForHost: (handTheStop: Effect.Effect<void>) => Effect.Effect<void>;
  /**
   * Closes the Turn's Background Tasks still open as `closing` says, with their subagents' Session
   * Items still open, and saves them, as when a Turn the user stopped on their stream ends, or that
   * stream does; tasks closed already stay as they are. A Turn's own end leaves them open.
   */
  readonly closeTasks: (closing: TaskClosing) => Effect.Effect<void>;
  /**
   * Captures the Turn's first Snapshot, or why it has none, for its next save, once `after` is
   * done within the first Snapshot's limit, before the message is handed to the Harness; once only,
   * and to its end once begun. A Snapshot of a Turn that is gone keeps no ref.
   */
  readonly captureBefore: (after: Effect.Effect<void>) => Effect.Effect<void>;
  /**
   * Closes the further messages of the user's still open in the Turn as interrupted, apart from
   * those in `kept`, and saves them, as when they were handed to a stream that has ended.
   */
  readonly closeUntaken: (kept: ReadonlySet<SessionItemId>) => Effect.Effect<void>;
  /**
   * Once the Turn's end is saved, captures its second Snapshot and list of changes and saves both,
   * uninterruptibly, once only; nothing for a Turn the Host cut, captured at the Host's next start,
   * nor for one whose first capture found no repository or no Git.
   */
  readonly captureAfter: Effect.Effect<void>;
}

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

  const messageUntaken = () => [...items.values()].some(isUntakenBut(new Set()));

  const closeOpen = (closing: ItemClosing, closes: (item: ItemWrite) => boolean) => {
    for (const item of items.values()) {
      if (item.closing === null && closes(item)) {
        items.set(item.id, { ...item, closing });
        changedItems.add(item.id);
      }
    }
  };

  const closeTurn = (ending: TurnEnding, at: number) => {
    closeOpen("interrupted", Predicate.not(isTaskOrItsWork(items)));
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

  const openRequest = () => [...items.values()].find(isOpenRequest);

  const saveMessage: StartedTurn["saveMessage"] = (message, permissionMode, keep) =>
    saving.withPermit(
      Effect.uninterruptible(
        Effect.suspend(() => {
          if (turn.end !== null) {
            return Effect.succeed<MessageTaking>({ _tag: "turnEnded" });
          }
          const waiting = openRequest();
          if (waiting !== undefined) {
            return Effect.succeed<MessageTaking>({ _tag: "requestOpen", itemId: waiting.id });
          }
          if (turn.permissionMode !== permissionMode) {
            return Effect.succeed<MessageTaking>({ _tag: "permissionModeChanged" });
          }
          return saveChanged.pipe(
            Effect.andThen(records.save(run.sessionId, { newItems: [message] }, { keep })),
            Effect.map(({ firstTitle }): MessageTaking => {
              items.set(message.id, message);
              return { _tag: "saved", firstTitle };
            }),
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
    return Effect.andThen(change(item), save);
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

  const capturingBefore = (after: Effect.Effect<void>) =>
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
  let beforeBegun = false;
  const captureBefore = (after: Effect.Effect<void>) =>
    Effect.uninterruptible(
      Effect.suspend(() => {
        const first = !beforeBegun;
        beforeBegun = true;
        return first ? capturingBefore(after) : Effect.void;
      }),
    );

  const saveInMode = <E = never>(permissionMode: PermissionMode | null, beside?: SavedBeside<E>) =>
    Effect.gen(function* () {
      const turns = [{ ...turn, permissionMode }];
      const { admitted } = yield* records
        .save(run.sessionId, { turns, conversations: [conversation] }, beside)
        .pipe(Effect.catchTag("ItemIdTaken", Effect.die));
      turn = admitted ? { ...turn, permissionMode } : turn;
      return admitted;
    });

  const runsIn = (permissionMode: PermissionMode) =>
    saving.withPermit(
      Effect.uninterruptible(
        Effect.suspend(() =>
          turn.permissionMode === permissionMode
            ? Effect.void
            : Effect.asVoid(saveInMode(permissionMode)),
        ),
      ),
    );

  const losesItsMode: StartedTurn["losesItsMode"] = (admits, keep) =>
    saving.withPermit(
      Effect.uninterruptible(
        Effect.suspend(() =>
          turn.permissionMode === null
            ? records.inOneStep(Effect.tap(admits, keep))
            : saveInMode(null, { admits, keep }),
        ),
      ),
    );

  const closeUntaken = (kept: ReadonlySet<SessionItemId>) =>
    saving.withPermit(
      Effect.andThen(
        Effect.sync(() => closeOpen("interrupted", isUntakenBut(kept))),
        saveChanged,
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

  const closeTasks = (closing: TaskClosing) =>
    saving.withPermit(
      Effect.andThen(
        Effect.sync(() => closeOpen(closing, isTaskOrItsWork(items))),
        saveChanged,
      ),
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
    permissionMode: () => turn.permissionMode,
    runsIn,
    losesItsMode,
    stopForHost,
    closeTasks,
    captureBefore,
    captureAfter,
    closeUntaken,
  } satisfies StartedTurn;
});
