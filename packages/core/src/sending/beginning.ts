import { Clock, Deferred, Effect, Fiber, FiberSet, Option, Queue } from "effect";
import { randomUUID } from "node:crypto";

import type { ResumedConversation, TurnStart } from "../harness-contract.ts";
import type { SlotFilling } from "../harness-slot.ts";
import { SessionRecords } from "../session-records.ts";
import type { ConversationWrite, ItemWrite, TurnWrite } from "../session-records/changes.ts";
import { HarnessStarted, SessionSettings, TurnId } from "../shapes.ts";
import type { PermissionMode, SessionId } from "../shapes.ts";
import { Snapshots } from "../snapshots.ts";
import type { TurnToRecord } from "../started-turn.ts";
import { fittedTitle } from "../titles.ts";
import { startTurn } from "../turns.ts";
import { handOverNext, oweHandOversAnew } from "./hand-over.ts";
import { keepNamedAhead, onceTheFileIsNamed, oweNameNotWritten } from "./naming.ts";
import { runStream } from "./open-streams.ts";
import type { TurnStarted } from "./open-streams.ts";
import { leaveTheList, owedAnew, owedMessage } from "./owed-message.ts";
import type { FirstMessage, HandedStart } from "./owed-message.ts";
import { dropContinuation } from "./continuation-pieces.ts";
import { afterTheSecondSnapshot, oweSecondSnapshot } from "./second-snapshots.ts";
import { sessionHere } from "./state.ts";
import type { SendingState } from "./state.ts";
import {
  giveTurn,
  isUnhandedContinuation,
  messagesOf,
  newStream,
  tellOutcome,
} from "./stream-state.ts";
import type { OpenStream, StreamState, StreamTurn } from "./stream-state.ts";
import { askStop, endStream } from "./stream-stops.ts";
import { stoppedBeforeTheHarness } from "./turn-ends.ts";

export interface TurnPlace {
  readonly sessionId: SessionId;
  readonly harness: SlotFilling;
  readonly folder: string;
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

export const newTurn = (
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
  saved: TurnToRecord["saved"] = "before",
) =>
  Effect.map(
    startTurn({
      sessionId,
      workingFolder: folder,
      turn,
      conversation,
      message,
      saved,
      sessionHere: Effect.map(state.projects.session(sessionId), Option.isSome),
      oweSecondSnapshot: oweSecondSnapshot(state, sessionId, turn.id),
      onceOver:
        turn.continues === undefined
          ? Effect.void
          : dropContinuation(state.owedWork, sessionId, turn.id),
    }).pipe(
      Effect.provideService(SessionRecords, state.records),
      Effect.provideService(Snapshots, state.snapshots),
    ),
    (started): Omit<StreamTurn, "identity"> => ({
      started,
      stopping: false,
      stopHanded: false,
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

const openStreamAfterTheOneBefore = Effect.fnUntraced(function* (
  state: SendingState,
  stream: StreamState,
  place: TurnPlace,
  start: TurnStart,
) {
  const { folder, harness, sessionId } = place;
  const { running, streams, taking } = state;
  const before = streams.get(sessionId);
  const holdsTheConversation = Effect.sync(() => {
    state.holding.set(sessionId, stream);
  });
  const run = runStream(stream, harness.adapter, start, {
    afterTheSecondSnapshot: afterTheSecondSnapshot(state, sessionId),
    whileTaking: (step) => taking.withPermit(step),
    beside: (recording) => FiberSet.run(running, recording),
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
    holdsTheConversation,
    turnSaved: Effect.andThen(
      keepNamedAhead(state, stream, sessionId),
      state.owedWork.wake(sessionId),
    ),
    hostStops: () => state.hostStops,
    handOver: (turn, first) => handOverOnce(state, stream, turn, first, place),
    planApproved: Effect.uninterruptible(planOffOnceApproved(state, sessionId)),
  });
  const holdsNoMore = () => {
    if (state.holding.get(sessionId) === stream) {
      state.holding.delete(sessionId);
    }
  };
  const nameAfterStream = taking.withPermit(
    Effect.suspend(() => {
      if (streams.get(sessionId) === stream) {
        streams.delete(sessionId);
      }
      holdsNoMore();
      return keepNamedAhead(state, stream, sessionId).pipe(
        Effect.andThen(oweNameNotWritten(state, sessionId)),
        Effect.andThen(state.owedWork.wake(sessionId)),
      );
    }),
  );
  const runIfStillHere = Effect.flatMap(
    taking.withPermit(Effect.suspend(() => sessionHere(state, sessionId))),
    (here) => (Option.isSome(here) && !state.hostStops ? run : Effect.void),
  );
  const fiber = yield* FiberSet.run(
    running,
    Effect.andThen(
      before === undefined
        ? run
        : Fiber.await(before.fiber).pipe(
            Effect.andThen(onceTheFileIsNamed(state, stream, sessionId, holdsTheConversation)),
            Effect.andThen(runIfStillHere),
          ),
      nameAfterStream,
    ),
  );
  const opened: OpenStream = Object.assign(stream, { fiber });
  streams.set(sessionId, opened);
  fiber.addObserver(() => {
    leaveTheList(messagesOf(opened.turn));
    holdsNoMore();
    if (streams.get(sessionId) === opened) {
      streams.delete(sessionId);
    }
  });
});

// A first message the Harness provably never read goes to a new stream once, with the messages sent
// into its Turn that were never handed over either; one that may have been read is closed (ADR 0025),
// as in Orca (#88). DM Bench's own goes there at its next try, as T3 Code starts one run anew (#108).
const handOverOnce = Effect.fnUntraced(function* (
  state: SendingState,
  from: StreamState,
  turn: StreamTurn,
  first: FirstMessage,
  place: TurnPlace,
) {
  if (
    turn.stopping ||
    state.hostStops ||
    Option.isNone(yield* sessionHere(state, place.sessionId))
  ) {
    return false;
  }
  const { sessionId } = place;
  const taken = turn.sentInto
    .filter(({ message }) => turn.started.neverHanded(message.id))
    .map(owedAnew);
  const stream = yield* newStream({
    ...turn,
    untakenStart: first.owed.message.id,
    overtook: false,
    first: {
      ...first,
      owed:
        first.origin._tag === "User"
          ? owedAnew(first.owed)
          : owedMessage(first.owed.message, Deferred.makeUnsafe()),
      mayPrepareAnotherStream: false,
    },
    sentInto: taken,
  });
  const owed = messagesOf(stream.turn);
  yield* turn.started.movesOn(oweHandOversAnew(state, sessionId, owed));
  leaveTheList(messagesOf(turn));
  tellOutcome(turn, "neverRead");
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

interface TurnToBegin
  extends
    Pick<TurnToRecord, "conversation" | "saved" | "turn">,
    Pick<FirstMessage, "mayPrepareAnotherStream" | "origin" | "owed"> {
  readonly item: ItemWrite;
}

const endContinuation = Effect.fnUntraced(function* (open: OpenStream) {
  yield* askStop(open, "deleteOrHost");
  yield* open.turn.started.take(stoppedBeforeTheHarness);
  tellOutcome(open.turn, "over");
  yield* endStream(open);
});

/**
 * Ends the Session's continuation, with its stream, where no Harness has its message yet: one of the
 * user's takes its place, as in T3 Code, where a newer run drops it (#108). Run under the permit of `taking`.
 */
export const endUnhandedContinuation = ({ streams }: SendingState, sessionId: SessionId) =>
  Effect.suspend(() => {
    const open = streams.get(sessionId);
    return open !== undefined && isUnhandedContinuation(open) ? endContinuation(open) : Effect.void;
  });

/**
 * Begins a Turn on `onOpen`, the open stream that takes it, else on a new one once the open one has
 * ended, with its message's hand-over owed. Run under the permit of `taking`.
 */
export const beginTurn = Effect.fnUntraced(function* (
  state: SendingState,
  place: TurnPlace & { readonly setTo: SessionSettings },
  onOpen: StreamState | undefined,
  { conversation, item, mayPrepareAnotherStream, origin, owed, saved, turn }: TurnToBegin,
) {
  const { records } = state;
  const { folder, sessionId, setTo } = place;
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
    ...(yield* recordTurn(state, sessionId, folder, turn, conversation, item, saved)),
    identity: { _tag: "User", message: item.id },
    first: { owed, start, origin, mayPrepareAnotherStream },
  };
  if (onOpen === undefined) {
    const open = state.streams.get(sessionId);
    yield* endUnhandedContinuation(state, sessionId);
    if (open !== undefined) {
      yield* endStream(open);
    }
    const resume = resumeOf(conversation);
    if (resume === null) {
      yield* records.keepNameWritten(conversation.id, title);
    }
    yield* openStreamAfterTheOneBefore(state, yield* newStream(streamTurn), place, {
      ...start,
      resume,
    });
  } else {
    giveTurn(onOpen, streamTurn);
    onOpen.lastWork = turn.startedAt;
    yield* Queue.offer(onOpen.inputs, { _tag: "StartTurn", ...next });
  }
  yield* handOverNext(state, sessionId, owed);
});
