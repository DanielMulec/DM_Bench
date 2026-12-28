import {
  Context,
  Effect,
  Exit,
  Fiber,
  FiberSet,
  Layer,
  Option,
  Queue,
  Scope,
  Semaphore,
} from "effect";

import { HarnessSlot } from "./harness-slot.ts";
import { Projects } from "./projects.ts";
import { SessionRecords } from "./session-records.ts";
import { Settings } from "./settings.ts";
import { Snapshots } from "./snapshots.ts";
import { StoredImages } from "./stored-images.ts";
import { UserMessage } from "./shapes.ts";
import type {
  AnswerRefused,
  RenameRefused,
  SendRefused,
  SessionId,
  SessionItemId,
  SettingsRefused,
} from "./shapes.ts";
import { takeAnswer } from "./sending/answers.ts";
import type { Answer } from "./sending/answers.ts";
import { deleteSession } from "./sending/deleting.ts";
import { handedOf, readImagesOfMessage, storedOf } from "./sending/images.ts";
import type { ImageOfMessage } from "./sending/images.ts";
import { nameWhenQuiet } from "./sending/naming.ts";
import {
  endStream,
  stopForHost,
  stopGrace,
  stopOnce,
  turnRuns,
  turnsStopWithin,
} from "./sending/open-streams.ts";
import {
  refuse,
  refuseHeldBack,
  refuseRequestOpen,
  refuseTaken,
  refuseWhileRunning,
} from "./sending/refusals.ts";
import { settingsForTurn, takeSettings } from "./sending/settings-change.ts";
import type { ChangeOfSession } from "./sending/settings-change.ts";
import { startTitleCall, startTurnFor, windowAccess } from "./sending/starting.ts";
import type { Message } from "./sending/starting.ts";
import { sessionHere } from "./sending/state.ts";
import type { SendingState } from "./sending/state.ts";

const clientMadeUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/**
 * Sending a message, directly: the Host saves the user's message as a Session Item under the
 * id its Client made, starts a Turn in the Project's folder and hands the message to the
 * Harness under that id, with what the Session is set to. The Turn runs on the Session's open
 * stream where that stream takes a next Turn, and else opens one. A further message, where the
 * Harness takes one while a Turn runs, is saved open in the running Turn and handed to its
 * stream directly, with its images as a Turn's message has them: no queue, no Receipt and no list of work owed is kept for it. The message
 * that gives a Session its first title also starts the one title call that replaces it, beside
 * the Turn.
 *
 * What a Session is set to, the writing of its title into its Harness Conversation and its
 * delete are changed here too, so that none of them crosses a message. A stream that waited
 * for the one before it does not start its Harness when, as it would start, the Host stops or
 * the Session is being deleted; a delete that begins after that stops its Turn.
 *
 * When the Host stops, each running Turn that no stop reached yet is stopped as the user stops
 * one, so that its Harness keeps that its work was stopped, and each open stream ends once no
 * Turn runs on it; the Host waits for the open streams and title calls a limited time only.
 */
export class Sending extends Context.Service<
  Sending,
  {
    /**
     * Sends the message, after the messages sent to its Session before it, its images read
     * before the permit that orders every Session's messages and found still stored again while
     * no stored file is removed, which lasts until the message is saved, so that no removal takes
     * an image the message names; that wait comes before the permit.
     * A message that was saved always starts its Turn or reaches the running one, also when its
     * Client goes away meanwhile. A message that starts with a command DM Bench holds back, with
     * the Slash Commands the Harness declares in the Session's folder as kept now, is refused and
     * nothing of it saved (`heldBackCommandOf`).
     */
    readonly send: (message: Message) => Effect.Effect<void, SendRefused>;
    /**
     * Stops the Session's running Turn, also one that is still starting. When no Turn runs,
     * it does nothing.
     */
    readonly stop: (sessionId: SessionId) => Effect.Effect<void>;
    /**
     * Hands the Harness the stop of one open Background Task of the Session, once; the running
     * Turn and the other tasks go on. When the task is not open, it does nothing.
     */
    readonly stopTask: (sessionId: SessionId, task: SessionItemId) => Effect.Effect<void>;
    /**
     * Hands the Harness the stop of each open Background Task of the Session, one after another,
     * in the order they started, each once; the running Turn goes on.
     */
    readonly stopAllTasks: (sessionId: SessionId) => Effect.Effect<void>;
    /** Hands the user's answer to the Turn that waits on the Harness Request. */
    readonly answer: (answer: Answer) => Effect.Effect<void, AnswerRefused>;
    /**
     * Changes what the Session is set to, from its next Turn on; no Turn starts between the
     * check and the save. It is refused while a Turn runs in the Session and for a value the
     * Harness Adapter does not declare, as a Permission Mode the Harness cannot run with the
     * picks the change makes. A change of the picks starts from the picks as the Client is
     * shown them, each that is no longer declared on Default, puts each pick it leaves
     * undeclared back on Default, as a thinking level the picked Model lacks, and saves a
     * Permission Mode the Harness cannot run with them as the one it falls back to, as the
     * Client is shown it. Any other change leaves the picks as saved, also one the Harness
     * does not offer at the moment.
     */
    readonly changeSettings: (change: ChangeOfSession) => Effect.Effect<void, SettingsRefused>;
    /**
     * Renames the Session as `Projects.rename` does, and writes the new title into its newest
     * Harness Conversation when the Session has no open stream, after the name write on its
     * way; else once its open stream has ended. Both go to their end also when the Client goes
     * away meanwhile.
     */
    readonly rename: (sessionId: SessionId, written: string) => Effect.Effect<void, RenameRefused>;
    /**
     * Deletes the Session: from its start on, a message, an answer and a change of what it is
     * set to are refused as for a Session the Host does not have, and no name write of it
     * starts; its running Turn is stopped, its open stream ended once no Turn runs on it, its
     * title call ended, and once they and its name write are done, or the Host's limit for
     * them is up, it is removed as
     * `SessionRecords.remove` does, and nothing a Turn reports later is saved for it; then the
     * refs of its Snapshots are removed from its Project's repository and the files its messages
     * named from the Data Folder, apart from a file a message of another Session names, once,
     * a failure logged and the delete done all the same. A rename
     * and a telling that it was seen, which change its row alone, still reach it until it is
     * removed. It runs to its end, also when its Client goes away, unless the Host's stop ends
     * it. A second delete waits for the first; a Session the Host does not have is left alone.
     */
    readonly delete: (sessionId: SessionId) => Effect.Effect<void>;
  }
>()("dm-bench/core/Sending") {
  static readonly layer = Layer.effect(
    Sending,
    Effect.gen(function* () {
      const slot = yield* HarnessSlot;
      const projects = yield* Projects;
      const records = yield* SessionRecords;
      const settings = yield* Settings;
      const snapshots = yield* Snapshots;
      const images = yield* StoredImages;
      const turnsScope = yield* Scope.make();
      const state: SendingState = {
        slot,
        projects,
        records,
        settings,
        snapshots,
        images,
        running: yield* FiberSet.make<void>().pipe(Scope.provide(turnsScope)),
        taking: yield* Semaphore.make(1),
        streams: new Map(),
        namings: new Map(),
        queuedNamings: new Set(),
        titleCalls: new Map(),
        deletions: new Map(),
        hostStops: false,
      };
      const { streams, taking } = state;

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
        if (!clientMadeUuid.test(message.itemId)) {
          return yield* refuse("itemIdInvalid", "A message's id is a UUID its Client made.");
        }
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
        if (yield* records.hasOpenRequest(message.sessionId)) {
          return yield* refuseRequestOpen;
        }
        const turnOpen = yield* records.hasOpenTurn(message.sessionId);
        if (turnOpen) {
          yield* refuseWhileRunning(slot.value.adapter, message.text);
        }
        return { harness: slot.value, folder: found.value.folder, turnOpen, images: named };
      });

      const sendIntoRunningTurn = Effect.fnUntraced(function* (
        message: Message,
        named: ReadonlyArray<ImageOfMessage>,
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
          );
        }
        const taking = yield* last.started
          .saveMessage({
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
          })
          .pipe(Effect.catchTag("ItemIdTaken", refuseTaken));
        if (taking._tag === "requestOpen") {
          return yield* refuseRequestOpen;
        }
        if (taking._tag === "saved") {
          yield* Queue.offer(stream.inputs, {
            _tag: "SendMessage",
            message: {
              id: message.itemId,
              text: message.text,
              images: handedOf(named),
            },
          });
          yield* startTitleCall(state, message, taking.firstTitle);
        }
        return taking._tag === "saved";
      });

      const take = Effect.fn("Sending.take")(function* (
        message: Message,
        named: ReadonlyArray<ImageOfMessage>,
      ) {
        const checked = yield* checkMessage(message, named);
        if (checked.turnOpen && (yield* sendIntoRunningTurn(message, named))) {
          return;
        }
        const setTo = yield* settingsForTurn(state, message.sessionId);
        yield* startTurnFor(state, { ...checked, message, setTo });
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

      const send = (message: Message) =>
        afterTheMessagesBefore(
          message.sessionId,
          Effect.flatMap(
            Option.match(slot, {
              onNone: () => Effect.succeed([]),
              onSome: ({ adapter }) => readImagesOfMessage(images, adapter, message.images ?? []),
            }),
            (named) =>
              Effect.flatMap(
                images.keeping(
                  storedOf(named).map(({ id }) => id),
                  taking.withPermit(Effect.uninterruptible(take(message, named))),
                ),
                Option.match({
                  onNone: () =>
                    refuse("imageNotFound", "The Host no longer has an image of the message."),
                  onSome: () => Effect.void,
                }),
              ),
          ),
        );

      const stop = (sessionId: SessionId) =>
        taking.withPermit(
          Effect.suspend(() => {
            const stream = streams.get(sessionId);
            return stream === undefined ? Effect.void : stopOnce(stream);
          }),
        );

      const handStops = (sessionId: SessionId, only: SessionItemId | undefined) =>
        taking.withPermit(
          Effect.sync(() => {
            const stream = streams.get(sessionId);
            for (const task of stream?.tasks.keys() ?? []) {
              if (
                stream !== undefined &&
                (only ?? task) === task &&
                !stream.stopsHanded.has(task)
              ) {
                stream.stopsHanded.add(task);
                Queue.offerUnsafe(stream.inputs, { _tag: "StopTask", task });
              }
            }
          }),
        );

      const answer = (given: Answer) => takeAnswer(state, given);

      const changeSettings = (change: ChangeOfSession) => takeSettings(state, change);

      const rename = (sessionId: SessionId, written: string) =>
        Effect.uninterruptible(
          Effect.andThen(
            projects.rename(sessionId, written),
            taking.withPermit(nameWhenQuiet(state, sessionId)),
          ),
        );

      return Sending.of({
        send,
        stop,
        stopTask: (sessionId, task) => handStops(sessionId, task),
        stopAllTasks: (sessionId) => handStops(sessionId, undefined),
        answer,
        changeSettings,
        rename,
        delete: (sessionId) => deleteSession(state, sessionId),
      });
    }),
  );
}
