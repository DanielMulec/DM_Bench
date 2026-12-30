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
import { RecordedItems } from "./recorded-items.ts";
import { secondIsWorthTrying, Snapshots } from "./snapshots.ts";
import type { TurnSide } from "./snapshots.ts";
import type { ItemWrite } from "./session-records/changes.ts";
import type { MessageTaking, StartedTurn, TaskClosing, TurnToRecord } from "./started-turn.ts";
import { HarnessStarted, TurnSnapshots } from "./shapes.ts";
import {
  isOpenRequest,
  isTaskOrItsWork,
  isWorkOfSubagentStartedBy,
  toolCallOfTask,
} from "./turn-items.ts";
import { usageOfBothEnds } from "./turn-usage.ts";
import type {
  PermissionMode,
  SessionItemId,
  StopReason,
  TurnEndReason,
  TurnUsage,
} from "./shapes.ts";

interface TurnEnding {
  readonly reason: TurnEndReason;
  readonly message: string | null;
  readonly stopReason: StopReason | null;
  readonly usage: TurnUsage | null;
}

/** Starts recording a Turn, from the moment its message is saved. */
export const startTurn = Effect.fnUntraced(function* (run: TurnToRecord) {
  const records = yield* SessionRecords;
  const snapshots = yield* Snapshots;
  const items = new RecordedItems(run.message);
  const { messages } = items;
  let turn = run.turn;
  let conversation = run.conversation;
  let turnChanged = false;
  let heldEnd: TurnEnding | null = null;
  let takenSinceTheHeldEnd = false;
  let hostStopping = false;
  let cutByHost = false;

  const saving = yield* Semaphore.make(1);
  const saveChanged = Effect.uninterruptible(
    Effect.suspend(() => {
      const changed = items.takeChanges();
      const withTurn = turnChanged;
      turnChanged = false;
      if (changed.items.length === 0 && !withTurn) {
        return Effect.void;
      }
      return records
        .save(run.sessionId, {
          ...changed,
          ...(withTurn ? { turns: [turn], conversations: [conversation] } : null),
        })
        .pipe(Effect.asVoid, Effect.orDie);
    }),
  );
  const save = saving.withPermit(saveChanged);

  const change = (item: ItemWrite) => Effect.sync(() => items.change(item));

  const moveResumePosition = (conversationId: string, position: string) =>
    Effect.sync(() => {
      conversation =
        conversation.conversationId === null || conversation.conversationId === conversationId
          ? { ...conversation, conversationId, resumeAt: position }
          : { id: randomUUID(), harness: conversation.harness, conversationId, resumeAt: position };
      turn = { ...turn, conversation: conversation.id };
      turnChanged = true;
    });

  const messageUntaken = () => items.some((item) => messages.holdsTheEnd(item));

  const closeTurn = (ending: TurnEnding, at: number) => {
    items.close(
      (item) => messages.closingAtTheEnd(item),
      Predicate.not(isTaskOrItsWork(items.byId)),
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
          takenSinceTheHeldEnd = false;
          return Effect.void;
        }
        closeTurn(ending, at);
        return saveChanged;
      }),
    );
  });

  const saveMessage: StartedTurn["saveMessage"] = (message, permissionMode, keep) =>
    saving.withPermit(
      Effect.uninterruptible(
        Effect.suspend(() => {
          if (turn.end !== null) {
            return Effect.succeed<MessageTaking>({ _tag: "turnEnded" });
          }
          const waiting = items.find(isOpenRequest);
          if (waiting !== undefined) {
            return Effect.succeed<MessageTaking>({ _tag: "requestOpen", itemId: waiting.id });
          }
          if (turn.permissionMode !== permissionMode) {
            return Effect.succeed<MessageTaking>({ _tag: "permissionModeChanged" });
          }
          return saveChanged.pipe(
            Effect.andThen(records.save(run.sessionId, { newItems: [message] }, { keep })),
            Effect.map(({ firstTitle }): MessageTaking => {
              items.addSaved(message);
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
          items.close("interrupted", (open) => isWorkOfSubagentStartedBy(ended, open, items.byId));
          items.change(task);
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
        const message = items.byId.get(report.id);
        if (message?.closing !== null) {
          return Effect.void;
        }
        items.confirm({ ...message, rawId: report.rawId });
        takenSinceTheHeldEnd = true;
        return save;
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

  const handing = (message: SessionItemId) =>
    saving.withPermit(
      Effect.uninterruptible(
        Effect.suspend(() =>
          turn.end !== null || cutByHost
            ? Effect.succeed(false)
            : Effect.andThen(
                records.markHanding(run.sessionId, message),
                Effect.sync(() => {
                  messages.set(message, "handed");
                  return true;
                }),
              ),
        ),
      ),
    );

  const neverRead = Effect.fnUntraced(function* (message: SessionItemId) {
    const at = yield* Clock.currentTimeMillis;
    yield* saving.withPermit(
      Effect.uninterruptible(
        Effect.suspend(() => {
          if (!messages.is(message, "handed")) {
            return Effect.void;
          }
          messages.set(message, "neverRead");
          const item = items.byId.get(message);
          if (item?.closing === "cancelled" && messages.closingAtTheEnd(item) === "interrupted") {
            items.change({ ...item, closing: "interrupted" });
          }
          if (turn.end === null && heldEnd !== null && !takenSinceTheHeldEnd && !messageUntaken()) {
            closeTurn(heldEnd, at);
          }
          return Effect.andThen(records.markNeverRead(run.sessionId, message), saveChanged);
        }),
      ),
    );
  });

  const movesOn = saving.withPermit(
    Effect.andThen(
      Effect.sync(() => {
        messages.oweAgain();
        items.close("cancelled", (item) => messages.isInDoubt(item));
      }),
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
        Effect.sync(() => items.close(closing, isTaskOrItsWork(items.byId))),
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
    handing,
    neverRead,
    neverHanded: (message) => messages.neverHanded(message),
    reportedNeverRead: (message) => messages.is(message, "neverRead"),
    movesOn,
  } satisfies StartedTurn;
});
