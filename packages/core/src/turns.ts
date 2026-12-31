/**
 * Recording a Turn: what the Harness Adapter reports of it, and a further message the user sends
 * into it, is saved into the Session Record. Streamed text is saved when its stream asks (ADR 0022)
 * and once more when its Session Item closes; each save is one numbered change.
 */
import { Clock, Effect, Exit, Option, Predicate, Semaphore } from "effect";

import { capturingOnce } from "./first-snapshot.ts";
import type { ItemReported, TurnReport } from "./harness-contract.ts";
import { SessionRecords } from "./session-records.ts";
import { RecordedItems } from "./recorded-items.ts";
import { Snapshots } from "./snapshots.ts";
import type { ConversationWrite, ItemWrite } from "./session-records/changes.ts";
import type { MessageTaking, StartedTurn, TurnEnding, TurnToRecord } from "./started-turn.ts";
import { HarnessStarted, TurnSnapshots } from "./shapes.ts";
import {
  isAnsweredRequest,
  isOpenRequest,
  isTaskOrItsWork,
  isWorkOfSubagentStartedBy,
  toolCallOfTask,
} from "./turn-items.ts";
import { conversationTold } from "./turn-conversation.ts";
import { endOnceHeldUp, failedUnexplained, followingItsEnd } from "./turn-endings.ts";
import { usageOfBothEnds } from "./turn-usage.ts";
import type { PermissionMode, SessionItemId } from "./shapes.ts";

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
  let stopping = false;
  let hostStopping = false;
  let cutByHost = false;
  let endToSave = false;
  let isSaved = run.saved === "before";

  const mayStartAgain = () =>
    !stopping &&
    failedUnexplained(turn) &&
    run.message !== null &&
    messages.neverHanded(run.message.id);

  const saving = yield* Semaphore.make(1);
  const saveChangedWith = (keep: Effect.Effect<void>) =>
    Effect.uninterruptible(
      Effect.suspend(() => {
        if (!isSaved) {
          return keep;
        }
        const changed = items.takeChanges();
        const withTurn = turnChanged;
        const withEnd = endToSave;
        turnChanged = false;
        endToSave = false;
        if (changed.items.length === 0 && !withTurn) {
          return keep;
        }
        const changes = {
          ...changed,
          ...(withTurn ? { turns: [turn], conversations: [conversation] } : null),
        };
        return records
          .save(run.sessionId, changes, {
            keep: () =>
              withEnd ? Effect.andThen(followingItsEnd(run, turn, mayStartAgain()), keep) : keep,
          })
          .pipe(Effect.asVoid, Effect.orDie);
      }),
    );
  const saveChanged = saveChangedWith(Effect.void);
  const save = saving.withPermit(saveChanged);

  const change = (item: ItemWrite) => Effect.sync(() => items.change(item));

  const goOnIn = (next: ConversationWrite) => {
    conversation = next;
    turn = { ...turn, conversation: next.id };
    turnChanged = true;
  };

  const messageUntaken = () => items.some((item) => messages.holdsTheEnd(item));

  const closeTurn = ({ message, reason, stopReason, usage }: TurnEnding, at: number) => {
    items.closeAtTheEnd(Predicate.not(isTaskOrItsWork(items.byId)));
    if (reason === "failed") {
      items.failAtTheEnd(stopReason);
    }
    turn = {
      ...turn,
      end: { at, reason, message, stopReason, notSent: null },
      usage,
    };
    turnChanged = true;
    heldEnd = null;
    endToSave = true;
  };

  const endAt = (reported: TurnEnding, at: number, keep: Effect.Effect<void> = Effect.void) => {
    if (turn.end !== null) {
      return keep;
    }
    const usage = usageOfBothEnds(heldEnd?.usage ?? null, reported.usage);
    if (!hostStopping || reported.reason !== "interrupted") {
      closeTurn({ ...reported, usage }, at);
      return saveChangedWith(keep);
    }
    cutByHost = true;
    if (usage !== null) {
      turn = { ...turn, usage };
      turnChanged = true;
    }
    return saveChangedWith(keep);
  };

  const end = Effect.fnUntraced(function* (reported: TurnEnding, mayHold = true) {
    const at = yield* Clock.currentTimeMillis;
    yield* saving.withPermit(
      Effect.suspend(() => {
        if (!mayHold || turn.end !== null || reported.reason !== "completed" || !messageUntaken()) {
          return endAt(reported, at);
        }
        heldEnd = { ...reported, usage: usageOfBothEnds(heldEnd?.usage ?? null, reported.usage) };
        takenSinceTheHeldEnd = false;
        return Effect.void;
      }),
    );
  });

  const saveMessage: StartedTurn["saveMessage"] = (message, mode, { keep, ...sent }) =>
    saving.withPermit(
      Effect.uninterruptible(
        Effect.suspend(() => {
          if (turn.end !== null) {
            return Effect.succeed<MessageTaking>({ _tag: "turnEnded" });
          }
          const waiting = [...items.byId.values()].find(isOpenRequest);
          if (waiting !== undefined) {
            return Effect.succeed<MessageTaking>({ _tag: "requestOpen", request: waiting.id });
          }
          if (turn.permissionMode !== mode) {
            return Effect.succeed<MessageTaking>({ _tag: "permissionModeChanged" });
          }
          return saveChanged.pipe(
            Effect.andThen(records.save(run.sessionId, { newItems: [message], ...sent }, { keep })),
            Effect.map((): MessageTaking => {
              items.addSaved(message);
              return { _tag: "saved" };
            }),
          );
        }),
      ),
    );

  const closedWithItsSubagent = (task: ItemWrite, requestsStay: boolean) =>
    saving.withPermit(
      Effect.uninterruptible(
        Effect.suspend(() => {
          const call = toolCallOfTask(task);
          const ended = new Set(call === null ? [] : [call]);
          items.close(
            "interrupted",
            (open) =>
              isWorkOfSubagentStartedBy(ended, open, items.byId) &&
              !(requestsStay && isOpenRequest(open)),
          );
          items.change(task);
          return saveChanged;
        }),
      ),
    );

  const takeItem = (report: ItemReported, requestsStay: boolean) =>
    Effect.suspend(() => takenItem(report, requestsStay));

  const takenItem = (report: ItemReported, requestsStay: boolean): Effect.Effect<void> => {
    const known = items.byId.get(report.id);
    if (known !== undefined && isAnsweredRequest(known)) {
      return Effect.void;
    }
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
      return closedWithItsSubagent(item, requestsStay);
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

  const take = (report: TurnReport, requestsStay = false): Effect.Effect<void> => {
    switch (report._tag) {
      case "ConversationBegan":
      case "ResumePositionMoved":
        goOnIn(conversationTold(conversation, report));
        return save;
      case "MessageTaken": {
        const message = items.byId.get(report.id);
        if (
          message === undefined ||
          !(message.closing === null || messages.is(message.id, "handed"))
        ) {
          return Effect.void;
        }
        items.confirm({ ...message, rawId: report.rawId });
        takenSinceTheHeldEnd = true;
        return save;
      }
      case "ItemReported":
        return takeItem(report, requestsStay);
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
      return end(endOnceHeldUp(heldEnd, stopping), false);
    }
    return Effect.andThen(
      Exit.isFailure(reported)
        ? Effect.logWarning("The Harness Adapter failed.", reported.cause)
        : Effect.logWarning("The Harness stopped without ending the Turn."),
      end({ reason: "failed", message: null, stopReason: null, usage: null }),
    );
  };

  const place = { folder: run.workingFolder, sessionId: run.sessionId, turnId: run.turn.id };

  const turnHere = Effect.suspend(() =>
    isSaved
      ? Effect.map(records.turn(run.sessionId, turn.id), Option.isSome)
      : Effect.map(run.sessionHere, (here) => here && !stopping && turn.end === null),
  );

  const captureBefore = capturingOnce(
    (after) => snapshots.captureFirst(place, turnHere, after),
    (taken) =>
      saving.withPermit(
        Effect.sync(() => {
          if (Option.isSome(taken)) {
            turn = { ...turn, snapshots: new TurnSnapshots({ before: taken.value, after: null }) };
            turnChanged = true;
          }
        }),
      ),
  );

  const inMode = (permissionMode: PermissionMode | null) => ({
    turns: [{ ...turn, permissionMode }],
    conversations: [conversation],
  });

  const runsIn = (permissionMode: PermissionMode) =>
    saving.withPermit(
      Effect.uninterruptible(
        Effect.gen(function* () {
          if (turn.permissionMode !== permissionMode) {
            yield* Effect.orDie(records.save(run.sessionId, inMode(permissionMode)));
            turn = { ...turn, permissionMode };
          }
        }),
      ),
    );

  const saveAnswer: StartedTurn["saveAnswer"] = ({ answered, holder, losesItsMode }, beside) =>
    saving.withPermit(
      Effect.uninterruptible(
        Effect.gen(function* () {
          yield* saveChanged;
          const changes = { items: [answered], ...(losesItsMode ? inMode(null) : null) };
          const { admitted } = yield* records
            .save(run.sessionId, changes, beside)
            .pipe(Effect.catchTag("ItemIdTaken", Effect.die));
          if (admitted) {
            turn = losesItsMode ? { ...turn, permissionMode: null } : turn;
            holder.noteAnswered(answered);
          }
          return admitted;
        }),
      ),
    );

  const saveTheFirstMark = (message: SessionItemId) => {
    const mark = records.markHanding(run.sessionId, message);
    if (isSaved) {
      return mark;
    }
    const newItems = run.message === null ? [] : [run.message];
    const whole = { conversations: [conversation], turns: [turn], newItems };
    return records.save(run.sessionId, whole, { keep: () => mark }).pipe(
      Effect.orDie,
      Effect.andThen(
        Effect.sync(() => {
          isSaved = true;
          turnChanged = false;
        }),
      ),
    );
  };

  const handing = (message: SessionItemId) =>
    saving.withPermit(
      Effect.uninterruptible(
        Effect.suspend(() =>
          turn.end !== null || cutByHost
            ? Effect.succeed(false)
            : Effect.andThen(
                saveTheFirstMark(message),
                Effect.sync(() => {
                  messages.set(message, "handed");
                  return true;
                }),
              ),
        ),
      ),
    );

  const endUnlessHeld = (keepEndHeld: boolean, at: number, keep: Effect.Effect<void>) => {
    const held = keepEndHeld || takenSinceTheHeldEnd || messageUntaken() ? null : heldEnd;
    return held === null ? saveChangedWith(keep) : endAt(endOnceHeldUp(held, stopping), at, keep);
  };

  const neverRead: StartedTurn["neverRead"] = (message, keepEndHeld, keep = Effect.void) =>
    Effect.flatMap(Clock.currentTimeMillis, (at) => {
      const noted = Effect.suspend(() => {
        const before = items.neverRead(message);
        if (before === null && !messages.is(message, "neverRead")) {
          return keep;
        }
        const unmark =
          before === "handed" ? records.markNeverRead(run.sessionId, message) : Effect.void;
        return endUnlessHeld(keepEndHeld, at, records.inOneStep(Effect.andThen(unmark, keep)));
      });
      return saving.withPermit(Effect.uninterruptible(noted));
    });

  const movesOn = (keep: Effect.Effect<void>) =>
    saving.withPermit(
      Effect.andThen(
        Effect.sync(() => {
          heldEnd = null;
          messages.oweAgain();
          items.close("cancelled", (item) => messages.isInDoubt(item));
        }),
        saveChangedWith(records.inOneStep(keep)),
      ),
    );

  const closeTasks: StartedTurn["closeTasks"] = (closing, tasks) =>
    saving.withPermit(
      Effect.andThen(
        Effect.sync(() => items.close(closing, isTaskOrItsWork(items.byId, tasks))),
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
    mayStartAgain,
    cutByHost: () => cutByHost,
    conversation: () => conversation,
    afterTheHarness,
    saveMessage,
    permissionMode: () => turn.permissionMode,
    runsIn,
    openRequest: (id) => {
      const item = items.byId.get(id);
      return item !== undefined && isOpenRequest(item) ? item : undefined;
    },
    answerGiven: (id) => {
      const content = items.byId.get(id)?.content;
      return content?._tag === "HarnessRequest" ? content.request.answer : null;
    },
    saveAnswer,
    noteAnswered: (answered) => items.noteSaved(answered),
    stopBegun: () => {
      stopping = true;
    },
    stopForHost,
    closeTasks,
    captureBefore,
    handing,
    neverRead,
    holdsAnEnd: () => heldEnd !== null,
    neverHanded: (message) => messages.neverHanded(message),
    reportedNeverRead: (message) => messages.is(message, "neverRead"),
    movesOn,
  } satisfies StartedTurn;
});
