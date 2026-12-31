import { Clock, Deferred, Effect, Fiber, FiberSet, Option, Queue } from "effect";
import { randomUUID } from "node:crypto";

import type { ResumedConversation, TurnStart } from "../harness-contract.ts";
import type { SlotFilling } from "../harness-slot.ts";
import { SessionRecords } from "../session-records.ts";
import { Snapshots } from "../snapshots.ts";
import type {
  ConversationWrite,
  ItemWrite,
  QueueChange,
  TurnWrite,
} from "../session-records/changes.ts";
import { HarnessStarted, SessionItemId, SessionSettings, TurnId } from "../shapes.ts";
import type { NotSentReason, PermissionMode, QueuedMessage, SessionId } from "../shapes.ts";
import { fittedTitle } from "../titles.ts";
import { startTurn } from "../turns.ts";
import type { ImageOfMessage } from "./images.ts";
import { savedAndOwed, savedInTurn } from "./message.ts";
import type { Message } from "./message.ts";
import { keepNamedAhead, writeTitle, titleCall } from "./naming.ts";
import { keepWhileRunning, runStream } from "./open-streams.ts";
import type { TurnStarted } from "./open-streams.ts";
import { endStream } from "./stream-stops.ts";
import { giveTurn, messagesOf, newStream } from "./stream-state.ts";
import type { OpenStream, StreamState, StreamTurn } from "./stream-state.ts";
import { handOverNext, oweHandOver, oweHandOversAnew } from "./hand-over.ts";
import { leaveTheList, owedAnew } from "./owed-message.ts";
import type { FirstMessage, HandedStart } from "./owed-message.ts";
import { refuseTaken } from "./refusals.ts";
import { sessionHere } from "./state.ts";
import type { SendingState } from "./state.ts";

/** What a message that starts a Turn starts it with, as Sending checked it. */
export interface TurnToStart {
  readonly message: Message;
  readonly images: ReadonlyArray<ImageOfMessage>;
  readonly harness: SlotFilling;
  readonly folder: string;
  readonly setTo: SessionSettings;
  /** What its start changes of the Session's queue. */
  readonly queue: QueueChange;
}

// Every start resumes at the conversation's end, with what was said in it outside DM Bench, as in
// T3 Code and Orca (#88); the position kept for the conversation is not handed over.
const resumeOf = (conversation: ConversationWrite): ResumedConversation | null =>
  conversation.conversationId === null
    ? null
    : { conversationId: conversation.conversationId, resumeAt: null };

const planOffOnceApproved = (state: SendingState, sessionId: SessionId) =>
  Effect.flatMap(state.settings.of(sessionId), (setTo) =>
    Option.isSome(setTo) && setTo.value.plan
      ? state.settings.save(
          sessionId,
          new SessionSettings({
            permissionMode: setTo.value.permissionMode,
            plan: false,
            picks: setTo.value.picks,
          }),
        )
      : Effect.void,
  );

const conversationToResume = Effect.fnUntraced(function* (
  { records }: SendingState,
  sessionId: SessionId,
  harness: SlotFilling["id"],
) {
  const resumable = Option.filter(
    yield* records.conversationOf(sessionId, harness),
    (kept) => kept.conversationId !== null,
  );
  return Option.getOrElse(resumable, (): ConversationWrite => ({
    id: randomUUID(),
    harness,
    conversationId: null,
    resumeAt: null,
  }));
});

const newTurn = (
  conversation: ConversationWrite,
  permissionMode: PermissionMode | null,
): Effect.Effect<TurnWrite> =>
  Effect.map(Clock.currentTimeMillis, (startedAt) => ({
    id: TurnId.make(randomUUID()),
    conversation: conversation.id,
    startedAt,
    end: null,
    usage: null,
    snapshots: null,
    changes: null,
    harnessStarted: null,
    permissionMode,
  }));

const recordTurn = (
  state: SendingState,
  sessionId: SessionId,
  folder: string,
  turn: TurnWrite,
  conversation: ConversationWrite,
  message: ItemWrite | null,
) =>
  Effect.map(
    startTurn({
      sessionId,
      workingFolder: folder,
      turn,
      conversation,
      message,
    }).pipe(
      Effect.provideService(SessionRecords, state.records),
      Effect.provideService(Snapshots, state.snapshots),
    ),
    (started): Omit<StreamTurn, "identity"> => ({
      started,
      stopping: false,
      stopAsked: Deferred.makeUnsafe(),
      untakenStart: message?.id ?? null,
      overtook: false,
      pendingModeRequest: null,
      first: null,
      sentInto: [],
    }),
  );

const startHarnessTurnUnlessGone = Effect.fnUntraced(function* (
  state: SendingState,
  stream: StreamState,
  sessionId: SessionId,
  folder: string,
  { task, turn: itsId }: TurnStarted,
) {
  if (state.hostStops || Option.isNone(yield* sessionHere(state, sessionId))) {
    return undefined;
  }
  const conversation = stream.turn.started.conversation();
  const turn: TurnWrite = {
    ...(yield* newTurn(conversation, stream.turn.started.permissionMode())),
    harnessStarted: new HarnessStarted({ task }),
  };
  yield* state.records.save(sessionId, { turns: [turn] }).pipe(Effect.orDie);
  const recorded = yield* recordTurn(state, sessionId, folder, turn, conversation, null);
  return { ...recorded, identity: { _tag: "Harness", turn: itsId } } satisfies StreamTurn;
});

// The name the Harness gave its conversation for the user's rename command is the Session's
// title as the user's, and, in the Harness's words, the name last written into that
// conversation, so nothing is written back (#72).
const takeName = (state: SendingState, stream: StreamState, sessionId: SessionId, name: string) =>
  Effect.uninterruptible(
    Effect.suspend(() => {
      const title = fittedTitle(name);
      if (title === null) {
        return Effect.logInfo("The Harness named its conversation with no words; nothing changed.");
      }
      const conversation = stream.turn.started.conversation().id;
      // A name DM Bench handed meanwhile may have reached Claude Code after the command's (#91).
      const raced = stream.namesHanded > stream.namesHandedAtTurn;
      return state.projects.rename(sessionId, title).pipe(
        Effect.andThen(state.records.keepNameWritten(conversation, raced ? null : name)),
        Effect.catchTag("RenameRefused", (refused) =>
          Effect.logInfo("The name the Harness gave was not taken.", refused.message),
        ),
      );
    }),
  );

type StreamPlace = Pick<TurnToStart, "folder" | "harness" | "message">;

const openStreamAfterTheOneBefore = Effect.fnUntraced(function* (
  state: SendingState,
  stream: StreamState,
  place: StreamPlace,
  start: TurnStart,
) {
  const { folder, harness, message } = place;
  const { namings, running, streams, taking } = state;
  const { sessionId } = message;
  const before = streams.get(sessionId);
  const waitsFor = before?.fiber ?? namings.get(sessionId);
  const run = runStream(stream, harness.adapter, start, {
    afterTheStreamBefore:
      before === undefined ? Effect.void : Effect.suspend(() => Fiber.awaitAll(before.seconds)),
    whileTaking: (step) => taking.withPermit(step),
    beside: (capture) => FiberSet.run(running, capture),
    harnessWait: harness.readyWait,
    projectTrustOn: state.projects.projectTrustOn,
    harnessStarted: (started) =>
      startHarnessTurnUnlessGone(state, stream, sessionId, folder, started),
    declared: (report) =>
      taking.withPermit(
        report._tag === "HarnessAnswered"
          ? state.settings.answered(folder, report.answer)
          : state.settings.slashCommandsChanged(folder, report.slashCommands),
      ),
    named: (name) => takeName(state, stream, sessionId, name),
    turnSaved: keepNamedAhead(state, stream, sessionId),
    hostStops: () => state.hostStops,
    handOver: (turn, first) => handOverOnce(state, stream, turn, first, place),
    planApproved: Effect.uninterruptible(planOffOnceApproved(state, sessionId)),
  });
  const nameAfterStream = taking.withPermit(
    Effect.suspend(() => {
      if (streams.get(sessionId) === stream) {
        streams.delete(sessionId);
      }
      return Effect.andThen(keepNamedAhead(state, stream, sessionId), writeTitle(state, sessionId));
    }),
  );
  stream.waitsForNaming = before === undefined && waitsFor !== undefined;
  const runIfStillHere = Effect.flatMap(
    taking.withPermit(
      Effect.suspend(() => {
        const waitedForNaming = stream.waitsForNaming;
        stream.waitsForNaming = false;
        return Effect.map(sessionHere(state, sessionId), (here) => ({ here, waitedForNaming }));
      }),
    ),
    ({ here, waitedForNaming }) =>
      Option.isSome(here) && !state.hostStops
        ? Effect.andThen(
            waitedForNaming ? taking.withPermit(writeTitle(state, sessionId)) : Effect.void,
            run,
          )
        : Effect.void,
  );
  const fiber = yield* FiberSet.run(
    running,
    Effect.andThen(
      waitsFor === undefined ? run : Effect.andThen(Fiber.await(waitsFor), runIfStillHere),
      nameAfterStream,
    ),
  );
  const opened: OpenStream = Object.assign(stream, { fiber });
  streams.set(sessionId, opened);
  fiber.addObserver(() => {
    leaveTheList(messagesOf(opened.turn));
    if (streams.get(sessionId) === opened) {
      streams.delete(sessionId);
    }
  });
});

// A first message the Harness provably never read goes to a new stream once, with the messages sent
// into its Turn that were never handed over either; one that may have been read is closed (ADR
// 0025), as in Orca after its idle process died (#88, "A Harness that died while idle").
const handOverOnce = Effect.fnUntraced(function* (
  state: SendingState,
  from: StreamState,
  turn: StreamTurn,
  first: FirstMessage,
  place: StreamPlace,
) {
  if (
    turn.stopping ||
    state.hostStops ||
    Option.isNone(yield* sessionHere(state, place.message.sessionId))
  ) {
    return false;
  }
  const { sessionId } = place.message;
  const taken = turn.sentInto
    .filter(({ message }) => turn.started.neverHanded(message.id))
    .map(owedAnew);
  const stream = yield* newStream({
    ...turn,
    untakenStart: first.owed.message.id,
    overtook: false,
    first: { ...first, owed: owedAnew(first.owed), moved: true },
    sentInto: taken,
  });
  const owed = messagesOf(stream.turn);
  yield* turn.started.movesOn(oweHandOversAnew(state, sessionId, owed));
  leaveTheList(messagesOf(turn));
  turn.first = null;
  turn.sentInto = [];
  yield* Queue.clear(from.inputs);
  yield* Queue.offerAll(
    stream.inputs,
    taken.map(({ message }) => ({
      _tag: "SendMessage" as const,
      intoTurn: turn.identity,
      message,
    })),
  );
  yield* openStreamAfterTheOneBefore(state, stream, place, {
    ...first.start,
    resume: resumeOf(turn.started.conversation()),
  });
  yield* handOverNext(state, sessionId, ...owed);
  return true;
}, Effect.uninterruptible);

/**
 * Saves the user's message as a new Turn's first Session Item with the hand-over owed: on `onOpen`,
 * the open stream that takes it, else on its own once the open stream ended; a first title starts
 * the title call. `keep` runs in the save's transaction. Run under the permit of `taking`.
 */
export const startTurnFor = Effect.fnUntraced(function* (
  state: SendingState,
  toStart: TurnToStart,
  onOpen: StreamState | undefined,
  keep: Effect.Effect<void>,
) {
  const { records } = state;
  const { folder, images, message, queue, setTo } = toStart;
  const { sessionId } = message;
  const open = state.streams.get(sessionId);
  const conversation =
    onOpen?.turn.started.conversation() ??
    (yield* conversationToResume(state, sessionId, toStart.harness.id));
  const turn = yield* newTurn(conversation, setTo.permissionMode);
  const { owed, saved: userMessage } = savedAndOwed(message, images, turn.id);
  const saved = yield* records
    .save(
      sessionId,
      {
        conversations: [conversation],
        turns: [turn],
        newItems: [userMessage],
        sentWith: setTo,
        queue: [queue],
      },
      { keep: Effect.andThen(keep, oweHandOver(state, sessionId, message.itemId)) },
    )
    .pipe(Effect.catchTag("ItemIdTaken", refuseTaken));
  const title = Option.match(yield* state.projects.session(sessionId), {
    onNone: () => null,
    onSome: (found) => found.title,
  });
  const next = {
    message: owed.message,
    title,
    permissionMode: setTo.permissionMode,
    plan: setTo.plan,
    picks: setTo.picks,
    todoList: yield* records.todoListOf(sessionId, conversation.id),
  };
  const start: HandedStart = { ...next, workingFolder: folder };
  const streamTurn: StreamTurn = {
    ...(yield* recordTurn(state, sessionId, folder, turn, conversation, userMessage)),
    identity: { _tag: "User", message: message.itemId },
    first: { owed, start, moved: false },
  };
  if (onOpen === undefined) {
    if (open !== undefined) {
      yield* endStream(open);
    }
    const resume = resumeOf(conversation);
    if (resume === null) {
      yield* records.keepNameWritten(conversation.id, title);
    }
    yield* openStreamAfterTheOneBefore(state, yield* newStream(streamTurn), toStart, {
      ...start,
      resume,
    });
  } else {
    giveTurn(onOpen, streamTurn);
    onOpen.lastWork = turn.startedAt;
    yield* Queue.offer(onOpen.inputs, { _tag: "StartTurn", ...next });
  }
  yield* handOverNext(state, sessionId, owed);
  yield* startTitleCall(state, message, saved.firstTitle);
});

/**
 * Takes the Queued Message as a Turn that failed for `notSent`, handed to no Harness, which holds the
 * rest of the queue as any failed Turn does. Run under the permit of `taking`.
 */
export const failQueued = Effect.fnUntraced(function* (
  state: SendingState,
  sessionId: SessionId,
  {
    harness,
    message,
    setTo,
  }: {
    readonly harness: SlotFilling;
    readonly message: QueuedMessage;
    readonly setTo: SessionSettings;
  },
  notSent: NotSentReason,
) {
  const conversation = yield* conversationToResume(state, sessionId, harness.id);
  const turn = yield* newTurn(conversation, setTo.permissionMode);
  const { id: queuedAs, images, sentBy, text } = message;
  const itemId = SessionItemId.make(randomUUID());
  const saved = savedInTurn({ itemId, queuedAs, sentBy, text }, images, turn.id);
  yield* state.records
    .save(sessionId, {
      conversations: [conversation],
      turns: [
        {
          ...turn,
          end: {
            at: turn.startedAt,
            reason: "failed",
            message: null,
            stopReason: null,
            notSent,
          },
        },
      ],
      newItems: [{ ...saved, closing: "cancelled" }],
      sentWith: setTo,
      queue: [
        { _tag: "Taken", message: queuedAs },
        { _tag: "Held", byWaitingForTasks: null },
      ],
    })
    .pipe(Effect.orDie);
});

/**
 * Starts the one title call that replaces the title a message gave its Session as its first
 * message with words, beside the Turn, where the Harness Adapter makes titles. Run under the
 * permit of `taking`.
 */
export const startTitleCall = Effect.fnUntraced(function* (
  state: SendingState,
  message: Message,
  firstTitle: string | null,
) {
  const makeTitle = Option.getOrUndefined(state.slot)?.adapter.makeTitle;
  if (firstTitle !== null && makeTitle !== undefined) {
    const calling = yield* FiberSet.run(
      state.running,
      titleCall(state, message.sessionId, firstTitle, makeTitle, message.text),
    );
    keepWhileRunning(state.titleCalls, message.sessionId, calling);
  }
});
