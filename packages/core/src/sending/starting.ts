import { Clock, Deferred, Duration, Effect, Fiber, FiberSet, Option, Queue } from "effect";
import { randomUUID } from "node:crypto";

import type { ResumedConversation, StreamInput, TurnStart } from "../harness-contract.ts";
import type { SlotFilling } from "../harness-slot.ts";
import { SessionRecords } from "../session-records.ts";
import { Snapshots } from "../snapshots.ts";
import type { ConversationWrite, ItemWrite, TurnWrite } from "../session-records/changes.ts";
import { HarnessStarted, SessionSettings, TurnId, UserMessage } from "../shapes.ts";
import type { SessionId, SessionItemId } from "../shapes.ts";
import { fittedTitle } from "../titles.ts";
import { startTurn } from "../turns.ts";
import { handedOf, storedOf } from "./images.ts";
import type { ImageOfMessage } from "./images.ts";
import { keepNamedAhead, writeTitle, titleCall } from "./naming.ts";
import { endStream, keepWhileRunning, openForNextTurn, runStream } from "./open-streams.ts";
import type { OpenStream, StreamState, StreamTurn } from "./open-streams.ts";
import { noHandOver } from "./hand-over.ts";
import type { HandedStart } from "./hand-over.ts";
import { refuse, refuseTaken } from "./refusals.ts";
import { sessionHere } from "./state.ts";
import type { SendingState } from "./state.ts";

// Until Pairing (ADR 0014), the Window's access is the only access.
export const windowAccess = "window";

/** A message of the user's, with the ids of its images as its Client named them. */
export interface Message {
  readonly sessionId: SessionId;
  readonly itemId: SessionItemId;
  readonly text: string;
  readonly images?: ReadonlyArray<string> | undefined;
}

/** What a message that starts a Turn starts it with, as Sending checked it. */
export interface TurnToStart {
  readonly message: Message;
  readonly images: ReadonlyArray<ImageOfMessage>;
  readonly harness: SlotFilling;
  readonly folder: string;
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
      stopAsked: Deferred.makeUnsafe(),
      untakenStart: message?.id ?? null,
      overtook: false,
      handOver: noHandOver,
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

const newStream = Effect.fnUntraced(function* (turn: StreamTurn) {
  return {
    inputs: yield* Queue.unbounded<StreamInput>(),
    takesTurn: undefined,
    turn,
    held: false,
    phase: "open",
    tasks: new Map(),
    stopsHanded: new Set(),
    subagents: new Map(),
    parents: new Map(),
    answered: new Set(),
    endNow: yield* Deferred.make<void>(),
    lastWork: yield* Clock.currentTimeMillis,
    seconds: [],
    naming: null,
    namesHanded: 0,
    namesHandedAtTurn: 0,
    namedAhead: null,
    waitsForNaming: false,
  } satisfies StreamState;
});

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
    harnessStarted: (task) => startHarnessTurnUnlessGone(state, stream, sessionId, folder, task),
    declared: (report) =>
      taking.withPermit(
        report._tag === "HarnessAnswered"
          ? state.settings.answered(folder, report.answer)
          : state.settings.slashCommandsChanged(folder, report.slashCommands),
      ),
    named: (name) => takeName(state, stream, sessionId, name),
    turnSaved: keepNamedAhead(state, stream, sessionId),
    hostStops: () => state.hostStops,
    handOver: (turn, handed) => handOverOnce(state, stream, turn, handed, place),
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
    if (streams.get(sessionId) === opened) {
      streams.delete(sessionId);
    }
  });
});

// A message the Harness provably never read goes to a new stream once, with the further messages
// the old stream's Harness Adapter never took; one it took may have been read and is closed (ADR
// 0025), as in Orca after its idle process died (#88, "A Harness that died while idle").
const handOverOnce = Effect.fnUntraced(function* (
  state: SendingState,
  from: StreamState,
  turn: StreamTurn,
  start: HandedStart,
  place: StreamPlace,
) {
  if (
    turn.stopping ||
    state.hostStops ||
    Option.isNone(yield* sessionHere(state, place.message.sessionId))
  ) {
    return false;
  }
  const stream = yield* newStream({ ...turn, handOver: noHandOver });
  const untaken = (yield* Queue.clear(from.inputs)).filter((input) => input._tag === "SendMessage");
  yield* Queue.offerAll(stream.inputs, untaken);
  yield* turn.started.closeUntaken(new Set(untaken.map((input) => input.message.id)));
  yield* openStreamAfterTheOneBefore(state, stream, place, {
    ...start,
    resume: resumeOf(turn.started.conversation()),
  });
  return true;
});

const takingAnswerLimit = Duration.seconds(5);

const takesTheTurn = (stream: StreamState, setTo: SessionSettings) => {
  const { takesTurn } = stream;
  if (takesTurn === undefined) {
    return Effect.succeed(false);
  }
  const { permissionMode, picks, plan } = setTo;
  return Effect.interruptible(takesTurn({ permissionMode, plan, picks })).pipe(
    Effect.timeoutOption(takingAnswerLimit),
    Effect.flatMap(
      Option.match({
        onNone: () =>
          Effect.as(
            Effect.logWarning(
              "The Harness Adapter did not say in time whether its stream takes the next Turn; it takes none.",
            ),
            false,
          ),
        onSome: Effect.succeed,
      }),
    ),
    Effect.catchTag("TakingNotAnswered", (failed) =>
      Effect.as(
        Effect.logWarning(
          "The Harness Adapter did not say whether its stream takes the next Turn; it takes none.",
          failed.message,
        ),
        false,
      ),
    ),
  );
};

// A change that would end a stream while a Background Task runs on it refuses the message, as in
// T3 Code (#93, `references/t3code/apps/server/src/orchestration-v2/Orchestrator.ts:6041-6056`).
const streamForNextTurn = Effect.fnUntraced(function* (
  state: SendingState,
  open: StreamState | undefined,
  setTo: SessionSettings,
) {
  if (open === undefined || state.hostStops || !openForNextTurn(open)) {
    return undefined;
  }
  if (yield* takesTheTurn(open, setTo)) {
    return open;
  }
  if (open.tasks.size > 0) {
    return yield* refuse(
      "backgroundTasksRunning",
      "A Background Task of the Session is open, and the stream it runs on cannot take a Turn with what the Session is set to now; its end would end the task.",
    );
  }
  return undefined;
});

/**
 * Saves the user's message as a new Turn's first Session Item, started on the open stream that
 * takes it, else on its own once that stream ended; a message giving the first title also starts
 * the title call. Run under the permit of `taking`.
 */
export const startTurnFor = Effect.fnUntraced(function* (
  state: SendingState,
  toStart: TurnToStart,
) {
  const { records } = state;
  const { folder, images, message, setTo } = toStart;
  const { sessionId } = message;
  const open = state.streams.get(sessionId);
  const onOpen = yield* streamForNextTurn(state, open, setTo);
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
    if (open !== undefined) {
      yield* endStream(open);
    }
    const resume = resumeOf(conversation);
    if (resume === null) {
      yield* records.keepNameWritten(conversation.id, title);
    }
    yield* openStreamAfterTheOneBefore(state, yield* newStream(streamTurn), toStart, {
      ...next,
      workingFolder: folder,
      resume,
      picks: setTo.picks,
    });
  } else {
    const handed = { ...next, workingFolder: folder, picks: setTo.picks };
    onOpen.turn = { ...streamTurn, handOver: { _tag: "pending", start: handed } };
    onOpen.namesHandedAtTurn = onOpen.namesHanded;
    onOpen.lastWork = turn.startedAt;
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
