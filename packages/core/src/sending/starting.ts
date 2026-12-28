import { Clock, Deferred, Effect, Fiber, FiberSet, Option, Queue } from "effect";
import { randomUUID } from "node:crypto";

import type {
  HarnessAdapter,
  ResumedConversation,
  StreamInput,
  TurnStart,
} from "../harness-contract.ts";
import { SessionRecords } from "../session-records.ts";
import { Snapshots } from "../snapshots.ts";
import type { ConversationWrite, ItemWrite, TurnWrite } from "../session-records/changes.ts";
import { HarnessStarted, SessionSettings, TurnId, UserMessage } from "../shapes.ts";
import type { SessionId, SessionItemId } from "../shapes.ts";
import { fittedTitle } from "../titles.ts";
import { startTurn } from "../turns.ts";
import { handedOf, storedOf } from "./images.ts";
import type { ImageOfMessage } from "./images.ts";
import { nameWhenQuiet, titleCall } from "./naming.ts";
import { endStream, keepWhileRunning, runStream, takesNextTurn } from "./open-streams.ts";
import type { OpenStream, StreamState, StreamTurn } from "./open-streams.ts";
import { refuseTaken } from "./refusals.ts";
import { sessionHere } from "./state.ts";
import type { SendingState } from "./state.ts";

// Until Pairing (ADR 0014), the Window's access is the only access.
export const windowAccess = "window";

/** A message of the user's, sent into a Session, with the ids of its images as its Client named them. */
export interface Message {
  readonly sessionId: SessionId;
  readonly itemId: SessionItemId;
  readonly text: string;
  readonly images?: ReadonlyArray<string> | undefined;
}

/** What a message that starts a Turn starts it with, as Sending checked it. */
export interface TurnToStart {
  readonly message: Message;
  /** The message's images, in their order. */
  readonly images: ReadonlyArray<ImageOfMessage>;
  /** The Harness Adapter in the Slot, under its Module's id. */
  readonly harness: { readonly id: string; readonly adapter: HarnessAdapter };
  /** The Working Folder of the Session. */
  readonly folder: string;
  /** What the Session is set to as its Turn starts. */
  readonly setTo: SessionSettings;
}

const resumeOf = (conversation: ConversationWrite): ResumedConversation | null =>
  conversation.conversationId === null
    ? null
    : { conversationId: conversation.conversationId, resumeAt: conversation.resumeAt };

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

const conversationFor = Effect.fnUntraced(function* (
  state: SendingState,
  { harness, message }: TurnToStart,
  open: StreamState | undefined,
) {
  if (open !== undefined) {
    return open.turn.started.conversation();
  }
  const resumable = Option.filter(
    yield* state.records.conversationOf(message.sessionId, harness.id),
    (kept) => kept.conversationId !== null,
  );
  return Option.getOrElse(resumable, (): ConversationWrite => ({
    id: randomUUID(),
    harness: harness.id,
    conversationId: null,
    resumeAt: null,
  }));
});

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
      planApproved: planOffOnceApproved(state, sessionId),
    }).pipe(
      Effect.provideService(SessionRecords, state.records),
      Effect.provideService(Snapshots, state.snapshots),
    ),
    (started): StreamTurn => ({
      started,
      stopping: false,
      untakenStart: message?.id ?? null,
      overtook: false,
    }),
  );

const startHarnessTurnUnlessGone = Effect.fnUntraced(function* (
  state: SendingState,
  stream: StreamState,
  sessionId: SessionId,
  folder: string,
  task: SessionItemId | null,
) {
  if (state.hostStops || Option.isNone(yield* sessionHere(state, sessionId))) {
    return undefined;
  }
  const conversation = stream.turn.started.conversation();
  const turn: TurnWrite = {
    id: TurnId.make(randomUUID()),
    conversation: conversation.id,
    startedAt: yield* Clock.currentTimeMillis,
    end: null,
    usage: null,
    snapshots: null,
    changes: null,
    harnessStarted: new HarnessStarted({ task }),
  };
  yield* state.records.save(sessionId, { turns: [turn] }).pipe(Effect.orDie);
  return yield* recordTurn(state, sessionId, folder, turn, conversation, null);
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
      return state.projects.rename(sessionId, title).pipe(
        Effect.andThen(state.records.keepNameWritten(conversation, name)),
        Effect.catchTag("RenameRefused", (refused) =>
          Effect.logInfo("The name the Harness gave was not taken.", refused.message),
        ),
      );
    }),
  );

const openStreamAfterTheOneBefore = Effect.fnUntraced(function* (
  state: SendingState,
  stream: StreamState,
  { folder, harness, message }: TurnToStart,
  start: TurnStart,
) {
  const { namings, running, streams, taking } = state;
  const { sessionId } = message;
  const before = streams.get(sessionId);
  const waitsFor = before?.fiber ?? namings.get(sessionId);
  const run = runStream(stream, harness.adapter, start, {
    afterTheStreamBefore:
      before === undefined ? Effect.void : Effect.suspend(() => Fiber.awaitAll(before.seconds)),
    whileTaking: (step) => taking.withPermit(step),
    beside: (capture) => FiberSet.run(running, capture),
    harnessStarted: (task) => startHarnessTurnUnlessGone(state, stream, sessionId, folder, task),
    declared: (report) =>
      taking.withPermit(
        report._tag === "HarnessAnswered"
          ? state.settings.answered(folder, report.answer)
          : state.settings.slashCommandsChanged(folder, report.slashCommands),
      ),
    named: (name) => takeName(state, stream, sessionId, name),
    hostStops: () => state.hostStops,
  });
  const nameAfterStream = taking.withPermit(
    Effect.suspend(() => {
      if (streams.get(sessionId) !== stream) {
        return Effect.void;
      }
      streams.delete(sessionId);
      return nameWhenQuiet(state, sessionId);
    }),
  );
  const runIfStillHere = Effect.flatMap(
    taking.withPermit(Effect.suspend(() => sessionHere(state, sessionId))),
    (here) => (Option.isSome(here) && !state.hostStops ? run : Effect.void),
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
    if (streams.get(sessionId) === opened) {
      streams.delete(sessionId);
    }
  });
});

/**
 * Saves the user's message as the first Session Item of a new Turn and starts the Turn: on the
 * Session's open stream, where that stream takes it, and else on a stream of its own, opened on
 * the Session's newest Harness Conversation, or a new one, once the stream before it has ended.
 * A held stream that does not take the Turn, as one opened with other picks while no Background
 * Task of it is open (`takesNextTurn`), is ended. The
 * message that gives the Session its first title also starts the one title call that replaces
 * it, beside the Turn. Run under the permit of `taking`.
 */
export const startTurnFor = Effect.fnUntraced(function* (
  state: SendingState,
  toStart: TurnToStart,
) {
  const { records } = state;
  const { folder, images, message, setTo } = toStart;
  const { sessionId } = message;
  const open = state.streams.get(sessionId);
  const onOpen =
    open !== undefined && !state.hostStops && takesNextTurn(open, setTo) ? open : undefined;
  const conversation = yield* conversationFor(state, toStart, onOpen);
  const turn: TurnWrite = {
    id: TurnId.make(randomUUID()),
    conversation: conversation.id,
    startedAt: yield* Clock.currentTimeMillis,
    end: null,
    usage: null,
    snapshots: null,
    changes: null,
    harnessStarted: null,
  };
  const userMessage: ItemWrite = {
    id: message.itemId,
    rawId: null,
    turnId: turn.id,
    closing: "completed",
    subagent: null,
    content: new UserMessage({
      text: message.text,
      sentBy: windowAccess,
      images: storedOf(images),
    }),
  };
  const saved = yield* records
    .save(sessionId, { conversations: [conversation], turns: [turn], newItems: [userMessage] })
    .pipe(Effect.catchTag("ItemIdTaken", refuseTaken));
  const title = Option.match(yield* state.projects.session(sessionId), {
    onNone: () => null,
    onSome: (found) => found.title,
  });
  const streamTurn = yield* recordTurn(state, sessionId, folder, turn, conversation, userMessage);
  const next = {
    message: {
      id: message.itemId,
      text: message.text,
      images: handedOf(images),
    },
    title,
    permissionMode: setTo.permissionMode,
    plan: setTo.plan,
    todoList: yield* records.todoListOf(sessionId, conversation.id),
  };
  if (onOpen === undefined) {
    if (open?.held === true) {
      yield* endStream(open);
    }
    const resume = resumeOf(conversation);
    if (resume === null) {
      yield* records.keepNameWritten(conversation.id, title);
    }
    const stream: StreamState = {
      inputs: yield* Queue.unbounded<StreamInput>(),
      setTo,
      turn: streamTurn,
      held: false,
      phase: "open",
      tasks: new Map(),
      stopsHanded: new Set(),
      subagents: new Map(),
      parents: new Map(),
      answered: new Set(),
      endNow: yield* Deferred.make<void>(),
      seconds: [],
    };
    yield* openStreamAfterTheOneBefore(state, stream, toStart, {
      ...next,
      workingFolder: folder,
      resume,
      picks: setTo.picks,
    });
  } else {
    onOpen.turn = streamTurn;
    yield* Queue.offer(onOpen.inputs, { _tag: "StartTurn", ...next });
  }
  yield* startTitleCall(state, message, saved.firstTitle);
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
