import {
  Context,
  Effect,
  Exit,
  Fiber,
  FiberSet,
  Layer,
  Option,
  Queue,
  Schema,
  Scope,
  Semaphore,
} from "effect";
import type { Result } from "effect";

import { BenchSettingsStore } from "./bench-settings.ts";
import { HarnessSlot } from "./harness-slot.ts";
import { OwedWork } from "./owed-work.ts";
import { Projects } from "./projects.ts";
import { Receipts } from "./receipts.ts";
import type { KeepReceipt } from "./receipts.ts";
import { SessionRecords } from "./session-records.ts";
import { Settings } from "./settings.ts";
import { Snapshots } from "./snapshots.ts";
import { StoredImages } from "./stored-images.ts";
import { ClientRequestId, UserMessage } from "./shapes.ts";
import type {
  AnswerRefused,
  RenameRefused,
  RequestIdUsed,
  SendRefused,
  SessionId,
  SessionNotFound,
  SettingsRefused,
} from "./shapes.ts";
import { takeAnswer } from "./sending/answers.ts";
import { messageRequest } from "./sending/client-requests.ts";
import type {
  Answer,
  ChangeOfSession,
  Rename,
  Seen,
  SessionItemRequest,
  SessionRequest,
} from "./sending/client-requests.ts";
import { deleteSession } from "./sending/deleting.ts";
import { handingOver, handOverNext, oweHandOver } from "./sending/hand-over.ts";
import { owedMessage } from "./sending/owed-message.ts";
import { sweepIdleStreams } from "./sending/idle-sweep.ts";
import { askTheStream, nextTurnOf } from "./sending/next-turn.ts";
import type { Asked } from "./sending/next-turn.ts";
import { handedOf, readImagesOfMessage, storedOf } from "./sending/images.ts";
import type { ImageOfMessage } from "./sending/images.ts";
import { stopGrace, turnsStopWithin } from "./sending/open-streams.ts";
import { turnRuns } from "./sending/stream-state.ts";
import { stopAllTasks, stopTask, stopTurn } from "./sending/stops.ts";
import { endStream, stopForHost } from "./sending/stream-stops.ts";
import {
  refuse,
  refuseHeldBack,
  refuseRequestOpen,
  refuseTaken,
  refuseWhileRunning,
} from "./sending/refusals.ts";
import { renameSession, tellSeen } from "./sending/row-changes.ts";
import { settingsForTurn, takeSettings } from "./sending/settings-change.ts";
import { startTitleCall, startTurnFor, windowAccess } from "./sending/starting.ts";
import type { Message } from "./sending/starting.ts";
import { sessionHere } from "./sending/state.ts";
import type { SendingState } from "./sending/state.ts";

const clientMadeId = Schema.decodeUnknownOption(ClientRequestId);

/**
 * Sending a message: the Host saves it under the id its Client made and hands it to a new Turn, on
 * the Session's open stream where that takes one, or to the running Turn, with no queue. What a
 * Session is set to, its name write and its delete change here too, so none crosses a message.
 */
export class Sending extends Context.Service<
  Sending,
  {
    /**
     * Saves the message after those sent to its Session before it, its images kept until then, with
     * the hand-over the Host owes, which follows also when its Client goes away. A refused one is
     * not saved, whatever its `SendRefusal`. Its own id is the request's, from its arrival on.
     */
    readonly send: (message: Message) => Effect.Effect<void, SendRefused>;
    /**
     * Stops the Session's running Turn, also one that is still starting. As it ends, the Session's
     * open Background Tasks close as interrupted, and its stream ends, held or not. When no Turn
     * runs, it does nothing.
     */
    readonly stop: (asked: SessionRequest) => Effect.Effect<void, RequestIdUsed>;
    /**
     * Hands the Harness the stop of one open Background Task of the Session, once; the running
     * Turn and the other tasks go on. When the task is not open, or the Session is being deleted,
     * it does nothing.
     */
    readonly stopTask: (asked: SessionItemRequest) => Effect.Effect<void, RequestIdUsed>;
    /**
     * Hands the Harness the stop of each open Background Task of the Session, one after another,
     * in the order they started, each once; the running Turn goes on. While the Session is being
     * deleted, it does nothing.
     */
    readonly stopAllTasks: (asked: SessionRequest) => Effect.Effect<void, RequestIdUsed>;
    readonly answer: (answer: Answer) => Effect.Effect<void, AnswerRefused | RequestIdUsed>;
    /**
     * Changes what the Session is set to from its next Turn on, also while a Turn runs; refused for
     * an undeclared value. New picks put each one left undeclared on Default; any other change
     * leaves the picks as saved.
     */
    readonly changeSettings: (
      change: ChangeOfSession,
    ) => Effect.Effect<void, SettingsRefused | RequestIdUsed>;
    /**
     * Renames the Session as `Projects.rename` does, and writes the title into its newest Harness
     * Conversation once its open stream has ended and the name write on its way is done; both go
     * to their end also when the Client goes away.
     */
    readonly rename: (asked: Rename) => Effect.Effect<void, RenameRefused | RequestIdUsed>;
    /** Keeps that the user sees the Session as `Projects.seen` does. */
    readonly seen: (asked: Seen) => Effect.Effect<void, SessionNotFound | RequestIdUsed>;
    /**
     * Deletes the Session, which takes nothing more from then on, as one the Host does not have; once
     * its Turn, stream, title call and name write end or reach the Host's limit, it is removed, then
     * its Snapshot refs and the files only it names where it can. The Host's stop alone cuts it.
     */
    readonly delete: (asked: SessionRequest) => Effect.Effect<void, RequestIdUsed>;
  }
>()("dm-bench/core/Sending") {
  static readonly layer = Layer.effect(
    Sending,
    Effect.gen(function* () {
      const slot = yield* HarnessSlot;
      const projects = yield* Projects;
      const receipts = yield* Receipts;
      const records = yield* SessionRecords;
      const settings = yield* Settings;
      const snapshots = yield* Snapshots;
      const images = yield* StoredImages;
      const benchSettings = yield* BenchSettingsStore;
      const owedWork = yield* OwedWork;
      const turnsScope = yield* Scope.make();
      const taking = yield* Semaphore.make(1);
      const owedMessages: SendingState["owedMessages"] = new Map();
      const state: SendingState = {
        slot,
        projects,
        receipts,
        records,
        settings,
        snapshots,
        images,
        owedWork,
        handingOver: handingOver({ owedMessages, taking }),
        owedMessages,
        running: yield* FiberSet.make<void>().pipe(Scope.provide(turnsScope)),
        taking,
        streams: new Map(),
        namings: new Map(),
        queuedNamings: new Set(),
        titleCalls: new Map(),
        deletions: new Map(),
        hostStops: false,
      };
      const { streams } = state;
      yield* owedWork.add(state.handingOver);
      yield* FiberSet.run(
        state.running,
        sweepIdleStreams(
          state,
          Effect.map(benchSettings.current, ({ idleTime }) => idleTime),
        ),
      );

      const stopStreamsForHost = Effect.flatMap(
        taking.withPermit(
          Effect.suspend(() => {
            state.hostStops = true;
            const open = [...streams.values()];
            const stopped = open.filter((stream) => !turnRuns(stream) || !stream.turn.stopping);
            const stopTurns = Effect.forEach(
              stopped.filter((stream) => turnRuns(stream)),
              stopForHost,
              { discard: true },
            );
            return Effect.as(
              Effect.andThen(stopTurns, Effect.forEach(open, endStream, { discard: true })),
              stopped,
            );
          }),
        ),
        (stopped) => Fiber.awaitAll(stopped.map((stream) => stream.fiber)),
      ).pipe(Effect.asVoid);
      yield* Effect.addFinalizer(() =>
        Effect.forkDetach(
          Effect.andThen(
            Effect.timeoutOption(stopStreamsForHost, turnsStopWithin),
            Scope.close(turnsScope, Exit.void),
          ),
        ).pipe(
          Effect.flatMap((closing) => Effect.timeoutOption(Fiber.await(closing), stopGrace)),
          Effect.asVoid,
        ),
      );

      const checkMessage = Effect.fnUntraced(function* (
        message: Message,
        named: ReadonlyArray<ImageOfMessage>,
      ) {
        if (Option.isNone(slot)) {
          return yield* refuse(
            "noHarness",
            "No Harness Adapter is registered, so no Harness can take a message.",
          );
        }
        const found = yield* sessionHere(state, message.sessionId);
        if (Option.isNone(found)) {
          return yield* refuse("sessionNotFound", "The Host has no such Session.");
        }
        yield* refuseHeldBack(
          message.text,
          (yield* settings.declarations(message.sessionId)).slashCommands,
        );
        const waiting = yield* records.openRequestOf(message.sessionId);
        if (Option.isSome(waiting)) {
          return yield* refuseRequestOpen(waiting.value);
        }
        const openTurn = yield* records.openTurnOf(message.sessionId);
        const turnOpen = Option.isSome(openTurn);
        if (turnOpen) {
          yield* refuseWhileRunning(slot.value.adapter, message.text, openTurn.value);
        }
        return { harness: slot.value, folder: found.value.folder, turnOpen, images: named };
      });

      const sendIntoRunningTurn = Effect.fnUntraced(function* (
        message: Message,
        named: ReadonlyArray<ImageOfMessage>,
        keep: KeepReceipt<undefined>,
      ) {
        const stream = streams.get(message.sessionId);
        if (stream === undefined) {
          return false;
        }
        const last = stream.turn;
        if (last.stopping) {
          return yield* refuse(
            "turnRunning",
            "The Turn in the Session is being stopped; a message can be sent when it has ended.",
            { _tag: "Turn", turnId: last.started.id },
          );
        }
        const {
          settings: { permissionMode },
          revision,
        } = yield* settingsForTurn(state, message.sessionId);
        const taking = yield* last.started
          .saveMessage(
            {
              id: message.itemId,
              rawId: null,
              turnId: last.started.id,
              closing: null,
              subagent: null,
              content: new UserMessage({
                text: message.text,
                sentBy: windowAccess,
                images: storedOf(named),
              }),
            },
            permissionMode,
            Effect.andThen(keep(undefined), oweHandOver(state, message.sessionId, message.itemId)),
          )
          .pipe(Effect.catchTag("ItemIdTaken", refuseTaken));
        if (taking._tag === "requestOpen") {
          return yield* refuseRequestOpen(taking.itemId);
        }
        // #88 takes T3 Code's refusal of a change of the mode while a turn is active as the refusal
        // of a message into a Turn that runs in another Permission Mode than the Session's.
        if (taking._tag === "permissionModeChanged") {
          const recordChange = yield* records.newestChangeOf(message.sessionId);
          return yield* refuse(
            "permissionModeChanged",
            `The Session's Permission Mode is ${permissionMode} and its running Turn runs in ${last.started.permissionMode() ?? "a mode not known yet"}; a message can be sent into the Turn once the modes are the same, or after the Turn has ended.`,
            {
              _tag: "TurnInAnotherMode",
              turnId: last.started.id,
              settingsRevision: revision,
              recordChange,
            },
          );
        }
        if (taking._tag === "saved") {
          const owed = owedMessage({
            id: message.itemId,
            text: message.text,
            images: handedOf(named),
          });
          last.sentInto = [...last.sentInto, owed];
          yield* Queue.offer(stream.inputs, { _tag: "SendMessage", message: owed.message });
          yield* handOverNext(state, message.sessionId, owed);
          yield* startTitleCall(state, message, taking.firstTitle);
        }
        return taking._tag === "saved";
      });

      const takeStep = Effect.fnUntraced(function* (
        message: Message,
        named: ReadonlyArray<ImageOfMessage>,
        asked: Asked | undefined,
        keep: KeepReceipt<undefined>,
      ) {
        if (state.hostStops) {
          return yield* refuse("hostStopping", "The Host is stopping; it takes no message.");
        }
        const checked = yield* checkMessage(message, named);
        if (checked.turnOpen && (yield* sendIntoRunningTurn(message, named, keep))) {
          return undefined;
        }
        const setTo = (yield* settingsForTurn(state, message.sessionId)).settings;
        const next = yield* nextTurnOf(state, message.sessionId, setTo, asked);
        if (next._tag === "ask") {
          return {
            stream: next.stream,
            turn: next.stream.turn,
            tasksOpen: next.stream.tasks.size,
            held: next.stream.held,
            setTo,
          };
        }
        const onOpen = next._tag === "take" ? next.stream : undefined;
        yield* startTurnFor(state, { ...checked, message, setTo }, onOpen, keep(undefined));
        return undefined;
      });

      // The images stay kept only while a step runs under the permit, never while a stream is
      // asked, so that no delete waits on an answer (#93).
      const step = (
        message: Message,
        request: ReturnType<typeof messageRequest>,
        read: Result.Result<ReadonlyArray<ImageOfMessage>, SendRefused>,
        asked: Asked | undefined,
      ) =>
        receipts.once(request, (keep) =>
          Effect.gen(function* () {
            const named = yield* Effect.fromResult(read);
            const taken = yield* images.keeping(
              storedOf(named).map(({ id }) => id),
              taking.withPermit(Effect.uninterruptible(takeStep(message, named, asked, keep))),
            );
            return Option.isSome(taken)
              ? taken.value
              : yield* refuse("imageNotFound", "The Host no longer has an image of the message.");
          }),
        );

      const take = Effect.fn("Sending.take")(function* (
        message: Message,
        request: ReturnType<typeof messageRequest>,
      ) {
        const read = yield* Effect.result(
          Option.match(slot, {
            onNone: () => Effect.succeed([]),
            onSome: ({ adapter }) => readImagesOfMessage(images, adapter, message.images ?? []),
          }),
        );
        let asked: Asked | undefined;
        for (;;) {
          const toAsk = yield* step(message, request, read, asked);
          if (toAsk === undefined) {
            return;
          }
          asked = { ...toAsk, takes: yield* askTheStream(state, toAsk.stream, toAsk.setTo) };
        }
      });

      const inOrder = new Map<
        SessionId,
        { readonly permit: Semaphore.Semaphore; sending: number }
      >();
      const afterTheMessagesBefore = <A, E>(sessionId: SessionId, sending: Effect.Effect<A, E>) =>
        Effect.acquireUseRelease(
          Effect.sync(() => {
            const order = inOrder.get(sessionId) ?? {
              permit: Semaphore.makeUnsafe(1),
              sending: 0,
            };
            order.sending += 1;
            inOrder.set(sessionId, order);
            return order;
          }),
          (order) => order.permit.withPermit(sending),
          (order) =>
            Effect.sync(() => {
              order.sending -= 1;
              if (order.sending === 0) {
                inOrder.delete(sessionId);
              }
            }),
        );

      const sendUnder = (id: ClientRequestId, message: Message) => {
        const request = messageRequest(id, message);
        return Effect.acquireUseRelease(
          receipts.once(request, (_keep, holdId) => Effect.sync(holdId)),
          (held) =>
            held === undefined
              ? Effect.void
              : afterTheMessagesBefore(message.sessionId, take(message, request)),
          (held) => Effect.sync(() => held?.()),
        ).pipe(Effect.catchTag("RequestIdUsed", (used) => refuse("itemIdTaken", used.message)));
      };

      // An id that is no UUID names no request, so its refusal keeps no Receipt (#100).
      const send = (message: Message) =>
        Option.match(clientMadeId(message.itemId), {
          onNone: () => refuse("itemIdInvalid", "A message's id is a UUID its Client made."),
          onSome: (id) => sendUnder(id, message),
        });

      return Sending.of({
        send,
        stop: (asked) => stopTurn(state, asked),
        stopTask: (asked) => stopTask(state, asked),
        stopAllTasks: (asked) => stopAllTasks(state, asked),
        answer: (given) => takeAnswer(state, given),
        changeSettings: (change) => takeSettings(state, change),
        rename: (asked) => renameSession(state, asked),
        seen: (asked) => tellSeen(state, asked),
        delete: (asked) => deleteSession(state, asked),
      });
    }),
  );
}
