import {
  Context,
  Effect,
  Exit,
  Fiber,
  FiberSet,
  Layer,
  Option,
  Schema,
  Scope,
  Semaphore,
  Stream,
} from "effect";
import type { Result } from "effect";
import { cpus } from "node:os";

import { BenchSettingsStore } from "./bench-settings.ts";
import { HarnessSlot } from "./harness-slot.ts";
import { OwedWork } from "./owed-work.ts";
import { Projects } from "./projects.ts";
import { Receipts } from "./receipts.ts";
import { SessionRecords } from "./session-records.ts";
import { Settings } from "./settings.ts";
import { Snapshots } from "./snapshots.ts";
import { StoredImages } from "./stored-images.ts";
import { ClientRequestId } from "./shapes.ts";
import type {
  AnswerRefused,
  BenchSettingsChange,
  QueueChangeOutcome,
  RenameRefused,
  RequestIdUsed,
  SendNowOutcome,
  SendRefused,
  SessionId,
  SessionNotFound,
  SettingsRefused,
} from "./shapes.ts";
import { takeSent } from "./sending/admission.ts";
import { handingAnswers, takeAnswer } from "./sending/answers.ts";
import type { AnswerToTake } from "./sending/answers.ts";
import { messageRequest } from "./sending/client-requests.ts";
import type {
  ChangeOfSession,
  QueuedEdit,
  QueuedMessageRequest,
  QueuedMove,
  Rename,
  Seen,
  SessionItemRequest,
  SessionRequest,
} from "./sending/client-requests.ts";
import { continuingTurns, removingUnsavedSnapshots } from "./sending/continuing.ts";
import { deleteSession, removingLeftovers } from "./sending/deleting.ts";
import { handingOver } from "./sending/hand-over.ts";
import { sweepIdleStreams } from "./sending/idle-sweep.ts";
import { makingTitles } from "./sending/making-titles.ts";
import { namingIntoFile, namingOnStream } from "./sending/naming.ts";
import { askTheStream } from "./sending/next-turn.ts";
import type { Asked } from "./sending/next-turn.ts";
import { readImagesOfMessage, storedOf } from "./sending/images.ts";
import type { ImageOfMessage } from "./sending/images.ts";
import type { SentMessage } from "./sending/message.ts";
import { editQueued, moveQueued, removeQueued, resumeQueue } from "./sending/queue-changes.ts";
import { inStepsUnderItsId, makeSendLane } from "./sending/send-lane.ts";
import { sendQueuedNow } from "./sending/send-now.ts";
import type { SendNow } from "./sending/send-now.ts";
import { makeStartPlaces } from "./sending/start-places.ts";
import { stopGrace, turnsStopWithin } from "./sending/open-streams.ts";
import { mayFreeTheNext, takeNextQueued } from "./sending/queue.ts";
import { turnRuns } from "./sending/stream-state.ts";
import { lookingForSecondSnapshots, takingSecondSnapshots } from "./sending/second-snapshots.ts";
import { stopAllTasks, stoppingTasks, stoppingTurns, stopTask, stopTurn } from "./sending/stops.ts";
import { endStream, stopForHost } from "./sending/stream-stops.ts";
import { refuse } from "./sending/refusals.ts";
import { renameSession, tellSeen } from "./sending/row-changes.ts";
import { takeSettings } from "./sending/settings-change.ts";
import type { SendingState } from "./sending/state.ts";
import { changeBenchSettings } from "./sending/withdrawing.ts";

// Orca bounds what its restart starts at once in the same way (#108).
const continuationsStartingAtOnce = Math.max(1, Math.min(6, cpus().length));

const clientMadeId = Schema.decodeUnknownOption(ClientRequestId);

/**
 * Sending a message: the Host saves it under the id its Client made and hands it to a new Turn or to
 * the running one, or queues it until the Harness can take it. What a Session is set to, its name
 * write and its delete change here too, so none crosses a message.
 */
export class Sending extends Context.Service<
  Sending,
  {
    /**
     * Saves the message after those sent to its Session before it, its images kept until then: queued,
     * or with the hand-over the Host owes, which follows once it is `answered`. A refused one is not
     * saved. Its own id is the request's. Unless it went into a Turn, it releases a held queue.
     */
    readonly send: (message: SentMessage) => Effect.Effect<void, SendRefused>;
    /**
     * Sends a Queued Message now, as the start of a Turn or into the running one, saved with the
     * hand-over as `send` does, or moves it to the front of the queue. A refused one stays queued.
     */
    readonly sendQueuedNow: (
      asked: SendNow,
    ) => Effect.Effect<SendNowOutcome, SendRefused | RequestIdUsed>;
    /** Replaces a Queued Message's text and images; an image it no longer names is removed as one never sent. */
    readonly editQueued: (
      edit: QueuedEdit,
    ) => Effect.Effect<QueueChangeOutcome, SendRefused | RequestIdUsed>;
    readonly removeQueued: (
      asked: QueuedMessageRequest,
    ) => Effect.Effect<QueueChangeOutcome, SessionNotFound | RequestIdUsed>;
    readonly moveQueued: (
      asked: QueuedMove,
    ) => Effect.Effect<QueueChangeOutcome, SessionNotFound | RequestIdUsed>;
    readonly resumeQueue: (
      asked: SessionRequest,
    ) => Effect.Effect<void, SessionNotFound | RequestIdUsed>;
    /**
     * Stops the Session's running Turn, also one still starting, once that is saved. As it ends, the
     * open Background Tasks close as interrupted, and its stream ends, held or not. Also when no Turn
     * runs, it holds the queue and closes, with no answer, each question a restart left open.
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
    /**
     * Saves the answer of a Harness Request and hands it to the Harness that waits for it. The answer
     * of a question a restart left open goes as a message of the user's, which releases no held queue.
     */
    readonly answer: (answer: AnswerToTake) => Effect.Effect<void, AnswerRefused | RequestIdUsed>;
    /**
     * Changes what the Session is set to from its next Turn on, also while a Turn runs; refused for
     * an undeclared value. New picks put each one left undeclared on Default; any other change
     * leaves the picks as saved.
     */
    readonly changeSettings: (
      change: ChangeOfSession,
    ) => Effect.Effect<void, SettingsRefused | RequestIdUsed>;
    /**
     * Renames the Session as `Projects.rename` does, and owes the title to its newest Harness
     * Conversation; also when the Client goes away.
     */
    readonly rename: (asked: Rename) => Effect.Effect<void, RenameRefused | RequestIdUsed>;
    /**
     * Changes DM Bench's own settings as `BenchSettingsStore.change` does. Going on with cut Turns
     * switched off drops each continuation whose message no Harness has been handed.
     */
    readonly changeBenchSettings: (change: BenchSettingsChange) => Effect.Effect<void>;
    /** Keeps that the user sees the Session as `Projects.seen` does. */
    readonly seen: (asked: Seen) => Effect.Effect<void, SessionNotFound | RequestIdUsed>;
    /**
     * Deletes the Session, which takes nothing more from then on, as one the Host does not have; once
     * its Turn, stream, title call and name write end or reach the Host's limit, it is removed, and
     * its Snapshot refs and the files only it names are owed. The Host's stop alone cuts it.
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
        benchSettings,
        snapshots,
        images,
        owedWork,
        handingOver: handingOver({ owedMessages, taking }, owedWork),
        owedMessages,
        running: yield* FiberSet.make<unknown, unknown>().pipe(Scope.provide(turnsScope)),
        taking,
        inSendLane: makeSendLane(),
        streams: new Map(),
        holding: new Map(),
        waitingForTheFile: new Set(),
        namings: new Map(),
        titleCalls: new Map(),
        secondSnapshots: new Map(),
        deletions: new Map(),
        startPlaces: makeStartPlaces(continuationsStartingAtOnce),
        hostStops: false,
      };
      const { streams } = state;
      const kinds = [
        state.handingOver,
        stoppingTurns(state),
        stoppingTasks(state),
        handingAnswers(state),
        namingOnStream(state),
        namingIntoFile(state),
        makingTitles(state),
        takingSecondSnapshots(state),
        lookingForSecondSnapshots(state),
        removingLeftovers(state),
        continuingTurns(state),
        removingUnsavedSnapshots(state),
      ];
      yield* Effect.forEach(kinds, owedWork.add, { discard: true });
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
              stopped.filter((stream) => turnRuns(stream) && !stream.endedBeforeTheHostStop),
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

      // The images stay kept only while a step runs under the permit, never while a stream is
      // asked, so that no delete waits on an answer (#93).
      const step = (
        message: SentMessage,
        request: ReturnType<typeof messageRequest>,
        read: Result.Result<ReadonlyArray<ImageOfMessage>, SendRefused>,
        asked: Asked | undefined,
      ) =>
        receipts.once(request, (keep) =>
          Effect.gen(function* () {
            const named = yield* Effect.fromResult(read);
            const taken = yield* images.keeping(
              storedOf(named).map(({ id }) => id),
              taking.withPermit(
                Effect.uninterruptible(takeSent(state, message, named, asked, keep)),
              ),
            );
            return Option.isSome(taken)
              ? taken.value
              : yield* refuse("imageNotFound", "The Host no longer has an image of the message.");
          }),
        );

      const take = Effect.fn("Sending.take")(function* (
        message: SentMessage,
        request: ReturnType<typeof messageRequest>,
      ) {
        const read = yield* Effect.result(
          Option.match(slot, {
            onNone: () => Effect.succeed([]),
            onSome: ({ adapter }) =>
              readImagesOfMessage(images, adapter, message.images ?? []).pipe(
                Effect.catchTag("ImagesRefused", (refused) =>
                  refuse(refused.reason, refused.message),
                ),
              ),
          }),
        );
        let asked: Asked | undefined;
        for (;;) {
          const toAsk = yield* step(message, request, read, asked);
          if (toAsk === undefined) {
            return;
          }
          asked = yield* askTheStream(state, toAsk);
        }
      });

      const sendUnder = (id: ClientRequestId, message: SentMessage) => {
        const request = messageRequest(id, message);
        return inStepsUnderItsId(
          receipts,
          request,
          state.inSendLane(message.sessionId, take(message, request)),
        ).pipe(Effect.catchTag("RequestIdUsed", (used) => refuse("itemIdTaken", used.message)));
      };

      // An id that is no UUID names no request, so its refusal keeps no Receipt (#100).
      const send = (message: SentMessage) =>
        Option.match(clientMadeId(message.itemId), {
          onNone: () => refuse("itemIdInvalid", "A message's id is a UUID its Client made."),
          onSome: (id) => sendUnder(id, message),
        });

      const takeNext = (sessionId: SessionId) =>
        takeNextQueued(state, sessionId).pipe(
          Effect.catchDefect((defect) =>
            Effect.logWarning("The next Queued Message could not be taken.", defect),
          ),
        );
      const saved = yield* records.saved;
      yield* FiberSet.run(
        state.running,
        Stream.runForEach(saved, (change) =>
          mayFreeTheNext(change)
            ? Effect.asVoid(FiberSet.run(state.running, takeNext(change.sessionId)))
            : Effect.void,
        ),
      );

      return Sending.of({
        send,
        sendQueuedNow: (asked) => sendQueuedNow(state, asked),
        editQueued: (edit) => editQueued(state, edit),
        removeQueued: (asked) => removeQueued(state, asked),
        moveQueued: (asked) => moveQueued(state, asked),
        resumeQueue: (asked) => resumeQueue(state, asked),
        stop: (asked) => stopTurn(state, asked),
        stopTask: (asked) => stopTask(state, asked),
        stopAllTasks: (asked) => stopAllTasks(state, asked),
        answer: (given) => takeAnswer(state, given),
        changeSettings: (change) => takeSettings(state, change),
        rename: (asked) => renameSession(state, asked),
        changeBenchSettings: (change) => changeBenchSettings(state, change),
        seen: (asked) => tellSeen(state, asked),
        delete: (asked) => deleteSession(state, asked),
      });
    }),
  );
}
