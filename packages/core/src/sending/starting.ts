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
import { SessionSettings, TurnId, UserMessage } from "../shapes.ts";
import type { SessionId, SessionItemId } from "../shapes.ts";
import { startTurn } from "../turns.ts";
import { nameWhenQuiet, titleCall } from "./naming.ts";
import { endStream, keepWhileRunning, runStream, takesNextTurn } from "./open-streams.ts";
import type { OpenStream, StreamToOpen } from "./open-streams.ts";
import { refuseTaken } from "./refusals.ts";
import { sessionHere } from "./state.ts";
import type { SendingState } from "./state.ts";

// Until Pairing (ADR 0014), the Window's access is the only access.
export const windowAccess = "window";

/** A message of the user's, sent into a Session. */
export interface Message {
  readonly sessionId: SessionId;
  readonly itemId: SessionItemId;
  readonly text: string;
}

/** What a message that starts a Turn starts it with, as Sending checked it. */
export interface TurnToStart {
  readonly message: Message;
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
  open: StreamToOpen | undefined,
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

const openStreamAfterTheOneBefore = Effect.fnUntraced(function* (
  state: SendingState,
  stream: StreamToOpen,
  { harness, message }: TurnToStart,
  start: TurnStart,
) {
  const { namings, running, streams, taking } = state;
  const { sessionId } = message;
  const waitsFor = streams.get(sessionId)?.fiber ?? namings.get(sessionId);
  const run = runStream(
    stream,
    harness.adapter,
    start,
    (change) => taking.withPermit(change),
    (capture) => FiberSet.run(running, capture),
  );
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
 * A held stream that does not take the Turn, as one opened with other picks, is ended. The
 * message that gives the Session its first title also starts the one title call that replaces
 * it, beside the Turn. Run under the permit of `taking`.
 */
export const startTurnFor = Effect.fnUntraced(function* (
  state: SendingState,
  toStart: TurnToStart,
) {
  const { records } = state;
  const { folder, harness, message, setTo } = toStart;
  const { sessionId } = message;
  const open = state.streams.get(sessionId);
  const onOpen =
    open !== undefined && !state.hostStops && takesNextTurn(open, setTo.picks) ? open : undefined;
  const conversation = yield* conversationFor(state, toStart, onOpen);
  const turn: TurnWrite = {
    id: TurnId.make(randomUUID()),
    conversation: conversation.id,
    startedAt: yield* Clock.currentTimeMillis,
    end: null,
    usage: null,
    snapshots: null,
    changes: null,
  };
  const userMessage: ItemWrite = {
    id: message.itemId,
    rawId: null,
    turnId: turn.id,
    closing: "completed",
    subagent: null,
    content: new UserMessage({ text: message.text, sentBy: windowAccess }),
  };
  const saved = yield* records
    .save(sessionId, { conversations: [conversation], turns: [turn], newItems: [userMessage] })
    .pipe(Effect.catchTag("ItemIdTaken", refuseTaken));
  const title = Option.match(yield* state.projects.session(sessionId), {
    onNone: () => null,
    onSome: (found) => found.title,
  });
  const started = yield* startTurn({
    sessionId,
    workingFolder: folder,
    optionsAnswered: state.settings.answered,
    turn,
    conversation,
    message: userMessage,
    planApproved: planOffOnceApproved(state, sessionId),
  }).pipe(
    Effect.provideService(SessionRecords, records),
    Effect.provideService(Snapshots, state.snapshots),
  );
  const streamTurn = { started, answered: new Set<SessionItemId>(), stopping: false };
  const handed = { id: message.itemId, text: message.text };
  if (onOpen === undefined) {
    if (open?.held === true) {
      yield* endStream(open);
    }
    const resume = resumeOf(conversation);
    if (resume === null) {
      yield* records.keepNameWritten(conversation.id, title);
    }
    const stream: StreamToOpen = {
      inputs: yield* Queue.unbounded<StreamInput>(),
      picks: setTo.picks,
      turn: streamTurn,
      held: false,
      ending: false,
      endNow: yield* Deferred.make<void>(),
    };
    yield* openStreamAfterTheOneBefore(state, stream, toStart, {
      workingFolder: folder,
      message: handed,
      resume,
      title,
      permissionMode: setTo.permissionMode,
      plan: setTo.plan,
      picks: setTo.picks,
    });
  } else {
    onOpen.turn = streamTurn;
    yield* Queue.offer(onOpen.inputs, {
      _tag: "StartTurn",
      message: handed,
      title,
      permissionMode: setTo.permissionMode,
      plan: setTo.plan,
    });
  }
  const { makeTitle } = harness.adapter;
  if (saved.firstTitle !== null && makeTitle !== undefined) {
    const calling = yield* FiberSet.run(
      state.running,
      titleCall(state, sessionId, saved.firstTitle, makeTitle, message.text),
    );
    keepWhileRunning(state.titleCalls, sessionId, calling);
  }
});
