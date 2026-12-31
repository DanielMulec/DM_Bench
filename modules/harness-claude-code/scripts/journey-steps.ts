import type { HostClient } from "@dm-bench/core/client";
import {
  Allow,
  AllowForSession,
  Approve,
  Deny,
  KeepPlanning,
  OwnAnswer,
  PickedOptions,
  QuestionAnswers,
  SessionItemId,
} from "@dm-bench/core/shapes";
import type {
  HarnessRequest,
  RequestAnswer,
  SessionId,
  SessionItem,
  SessionRow,
  SessionUpdate,
  SettingsOfSession,
} from "@dm-bench/core/shapes";
import { Clock, Data, Duration, Effect, Option, Queue, Stream } from "effect";
import type { PlatformError, Scope } from "effect";
import { randomUUID } from "node:crypto";

import { noticeTurnWithin, startUpLimit } from "../src/host.ts";
import type { DeleteSeen, JourneyOptions, RequestReply } from "./journey-types.ts";
import { heldOf } from "./held.ts";
import { awaitGone, claudeProcesses, stillRunning } from "./processes.ts";
import type { ProcessIdentity } from "./processes.ts";
import { stopEachTaskInTurn, stopTheFirstTaskThenTheOthersWithStopAll } from "./stopping-tasks.ts";

/**
 * The first Turn named no Harness Conversation, or none by a UUID, so there is no file of it
 * to move away.
 */
export class NoConversationNamed extends Data.TaggedError("NoConversationNamed")<{
  /** The scratch folder the first Turn ran in. */
  readonly workingFolder: string;
}> {}

const answerFor = (
  reply: Exclude<RequestReply, "stop" | "stopTask">,
  request: HarnessRequest["request"],
  words: string | null,
): RequestAnswer => {
  switch (reply) {
    case "allow":
      return new Allow({});
    case "allowForSession":
      return new AllowForSession({});
    case "deny":
      return new Deny({ words });
    case "approve":
      return new Approve({});
    case "keepPlanning":
      return new KeepPlanning({ words });
    case "pick": {
      const questions = request._tag === "Question" ? request.questions : [];
      return new QuestionAnswers({
        answers: questions.map((question, index) =>
          words !== null && index === questions.length - 1
            ? new OwnAnswer({ text: words })
            : new PickedOptions({
                labels: question.options
                  .slice(0, question.multiSelect ? 2 : 1)
                  .map((option) => option.label),
              }),
        ),
      });
    }
  }
};

/** Opens the Session's settings and waits for Claude Code's start-up answer, a limited time. */
export const awaitStartUp = Effect.fnUntraced(function* (client: HostClient, sessionId: SessionId) {
  const told = yield* Queue.unbounded<SettingsOfSession>();
  yield* client.OpenSessionSettings({ sessionId }).pipe(
    Stream.runForEach((settings) => Queue.offer(told, settings)),
    Effect.forkScoped,
  );
  const answered = yield* Effect.gen(function* () {
    for (;;) {
      const settings = yield* Queue.take(told);
      if (settings.declared.options.length > 0) {
        return settings;
      }
    }
  }).pipe(Effect.timeoutOption(Duration.sum(startUpLimit, Duration.seconds(5))));
  return {
    declaredAtStart: Option.getOrUndefined(answered),
    leftAfterStartUp: yield* awaitGone(claudeProcesses()),
  };
});

/** The titles the rows of a Session give, each once, in their order. */
export const titlesOf = (rows: ReadonlyArray<SessionRow>): ReadonlyArray<string> => [
  ...new Set(rows.flatMap(({ title }) => (title === null ? [] : [title]))),
];

const titleWithin = Duration.seconds(60);

/** Follows the list's rows of the Session, and a wait for its second title. */
export const followRows = Effect.fnUntraced(function* (client: HostClient, sessionId: SessionId) {
  const rows: Array<SessionRow> = [];
  yield* client.OpenList().pipe(
    Stream.runForEach((update) =>
      Effect.sync(() => {
        if (update._tag === "WholeList") {
          rows.push(
            ...update.projects.flatMap(({ sessions }) =>
              sessions.filter((row) => row.id === sessionId),
            ),
          );
        } else if (
          (update._tag === "SessionStarted" || update._tag === "SessionRowChanged") &&
          update.row.id === sessionId
        ) {
          rows.push(update.row);
        }
      }),
    ),
    Effect.forkScoped,
  );
  const awaitTitle = Effect.fnUntraced(function* () {
    const until = (yield* Clock.currentTimeMillis) + Duration.toMillis(titleWithin);
    while (titlesOf(rows).length < 2 && (yield* Clock.currentTimeMillis) < until) {
      yield* Effect.sleep("200 millis");
    }
    return titlesOf(rows);
  });
  return { rows, awaitTitle };
});

/** Deletes the Session, with what the live check sees of the delete. */
export const deleteNow = Effect.fnUntraced(function* (client: HostClient, sessionId: SessionId) {
  const runningAtDelete = claudeProcesses();
  yield* client.DeleteSession({ sessionId });
  const leftAtAnswer = stillRunning(runningAtDelete);
  const whole = yield* client.OpenList().pipe(Stream.runHead);
  const listed =
    Option.isSome(whole) && whole.value._tag === "WholeList"
      ? whole.value.projects.some(({ sessions }) => sessions.some((row) => row.id === sessionId))
      : undefined;
  const opened = yield* client
    .OpenSession({ sessionId })
    .pipe(
      Stream.runHead,
      Effect.match({ onFailure: (error) => error._tag, onSuccess: () => "opened" }),
    );
  return { runningAtDelete, leftAtAnswer, listed, opened } satisfies DeleteSeen;
});

const openTaskWhoseSubagentMade = (items: ReadonlyMap<string, SessionItem>, item: SessionItem) =>
  [...items.values()].find(
    (task) =>
      task.content._tag === "BackgroundTask" &&
      task.closing === null &&
      task.content.toolCall !== null &&
      (task.content.toolCall === item.subagent?.id ||
        task.content.toolCall === item.subagent?.parent),
  );

const replyTo = (
  client: HostClient,
  sessionId: SessionId,
  item: SessionItem,
  request: HarnessRequest["request"],
  reply: RequestReply | undefined,
  { replyAfter, words }: JourneyOptions,
  items: ReadonlyMap<string, SessionItem>,
) => {
  const task = openTaskWhoseSubagentMade(items, item);
  const answer =
    reply === undefined
      ? Effect.void
      : reply === "stop"
        ? client.StopTurn({ sessionId })
        : reply === "stopTask"
          ? task === undefined
            ? Effect.logWarning("No open Background Task asked; nothing was stopped.")
            : client.StopBackgroundTask({ sessionId, itemId: task.id })
          : client.AnswerRequest({
              sessionId,
              itemId: item.id,
              answer: answerFor(reply, request, words ?? null),
            });
  return replyAfter === undefined
    ? answer
    : Effect.sleep(replyAfter).pipe(
        Effect.andThen(answer),
        Effect.catch((error) => Effect.logWarning("The answer was refused.", error)),
        Effect.forkScoped,
        Effect.asVoid,
      );
};

// Past the wait the Harness Adapter holds its stream for a Turn of Claude Code's own after the
// last Background Task (#63), after which its process stays for the next message (#89).
const processesPastTheNoticeWait = Effect.andThen(
  Effect.sleep(Duration.sum(noticeTurnWithin, Duration.seconds(2))),
  Effect.sync(claudeProcesses),
);

const stopsTheTurn = (options: JourneyOptions, index: number, last: boolean): boolean =>
  (index === 0 && options.stopFirstTurn === true) || (last && options.stopLastTurn === true);

const afterTheLastTurn = Effect.fnUntraced(function* (
  client: HostClient,
  sessionId: SessionId,
  options: JourneyOptions,
  received: Queue.Queue<SessionUpdate>,
  updates: Array<SessionUpdate>,
  replyToEachOpenRequest: () => Effect.Effect<void, unknown, Scope.Scope>,
) {
  if (options.stopTasks === true) {
    yield* stopTheFirstTaskThenTheOthersWithStopAll(client, sessionId, received, updates);
    return yield* processesPastTheNoticeWait;
  }
  if (options.stopEachTask === true) {
    yield* stopEachTaskInTurn(client, sessionId, received, updates);
    return yield* processesPastTheNoticeWait;
  }
  if (options.awaitBackground === true) {
    const quiet = () => {
      const { items, turns } = heldOf(updates);
      const tasks = [...items.values()].filter((item) => item.content._tag === "BackgroundTask");
      return (
        ([...turns.values()].some((turn) => turn.harnessStarted !== null && turn.end !== null) ||
          tasks.some((task) => task.closing === "interrupted")) &&
        [...turns.values()].every((turn) => turn.end !== null) &&
        tasks.every((task) => task.closing !== null)
      );
    };
    yield* Effect.gen(function* () {
      while (!quiet()) {
        updates.push(yield* Queue.take(received));
        yield* replyToEachOpenRequest();
      }
    }).pipe(Effect.timeout("3 minutes"), Effect.scoped);
    return yield* processesPastTheNoticeWait;
  }
  return [];
});

const millisSinceIfNoneLeft = (since: number, left: ReadonlyArray<ProcessIdentity>) =>
  Effect.map(Clock.currentTimeMillis, (now) => (left.length === 0 ? now - since : null));

/** Sends each message in the Session once the Turn before has ended. */
export const sendEach = Effect.fnUntraced(function* (
  client: HostClient,
  sessionId: SessionId,
  messages: ReadonlyArray<string>,
  options: JourneyOptions,
  loseConversation: (
    conversationId: string | null,
  ) => Effect.Effect<void, NoConversationNamed | PlatformError.PlatformError>,
  inWorkingFolder: () => ReadonlyArray<string>,
  betweenTurns: (conversationId: string | null) => Effect.Effect<void>,
  storeImages: (files: ReadonlyArray<string>) => Effect.Effect<ReadonlyArray<string>>,
) {
  const received = yield* Queue.unbounded<SessionUpdate>();
  yield* client.OpenSession({ sessionId }).pipe(
    Stream.runForEach((update) => Queue.offer(received, update)),
    Effect.forkScoped,
  );
  const updates: Array<SessionUpdate> = [];
  const messageIds: Array<SessionItemId> = [];
  let sentIntoId: SessionItemId | undefined;
  let runningDuringTurn: ReadonlyArray<ProcessIdentity> = [];
  let runningWhenStopped: ReadonlyArray<ProcessIdentity> = [];
  let leftAfterTurnStop: ReadonlyArray<ProcessIdentity> = [];
  let stoppedAt = 0;
  let goneAfterTheStopMillis: number | null = null;
  let repliesGiven = 0;
  const inWorkingFolderAtReplies: Array<ReadonlyArray<string>> = [];
  const nextReply = () => {
    const replies = options.replies ?? [];
    const reply = replies[Math.min(repliesGiven, replies.length - 1)];
    repliesGiven += 1;
    inWorkingFolderAtReplies.push(inWorkingFolder());
    return reply;
  };
  const answered = new Set<SessionItemId>();
  const replyToEachOpenRequest = Effect.fnUntraced(function* () {
    const { items } = heldOf(updates);
    for (const item of items.values()) {
      if (
        item.content._tag === "HarnessRequest" &&
        item.closing === null &&
        !answered.has(item.id)
      ) {
        answered.add(item.id);
        yield* replyTo(client, sessionId, item, item.content.request, nextReply(), options, items);
      }
    }
  });
  for (const [index, text] of messages.entries()) {
    if (index === 1) {
      const [first] = heldOf(updates).turns.values();
      yield* betweenTurns(first?.conversation.conversationId ?? null);
      if (options.loseConversation === true) {
        yield* loseConversation(first?.conversation.conversationId ?? null);
      }
    }
    const messageId = SessionItemId.make(randomUUID());
    messageIds.push(messageId);
    const images = yield* storeImages(index === 0 ? (options.images ?? []) : []);
    yield* client.SendMessage({ sessionId, itemId: messageId, text, images });
    const last = index === messages.length - 1;
    const stopTurn = stopsTheTurn(options, index, last);
    const sendInto = index === 0 ? options.sendWhileRunning : undefined;
    const stopAfterSending = sendInto?.thenStop === true;
    const cutWhileStreaming = last && options.cutLastTurn !== undefined;
    let stopped = false;
    const holds = (kind: "AnswerText" | "ToolCall", open: boolean) => {
      const { items } = heldOf(updates);
      const turnId = items.get(messageId)?.turnId;
      return [...items.values()].some(
        (item) =>
          item.turnId === turnId && item.content._tag === kind && (!open || item.closing === null),
      );
    };
    const answering = () => holds("AnswerText", false);
    const sendIntoWhenDue = Effect.fnUntraced(function* () {
      if (sendInto === undefined || sentIntoId !== undefined) {
        return;
      }
      if (sendInto.when === "toolRuns" ? holds("ToolCall", true) : answering()) {
        sentIntoId = SessionItemId.make(randomUUID());
        yield* client.SendMessage({
          sessionId,
          itemId: sentIntoId,
          text: sendInto.text,
          images: yield* storeImages(sendInto.images ?? []),
        });
      }
    });
    const stopWhenDue = Effect.fnUntraced(function* () {
      const due = (stopTurn && answering()) || (stopAfterSending && sentIntoId !== undefined);
      if (due && !stopped) {
        stopped = true;
        runningWhenStopped = claudeProcesses();
        stoppedAt = yield* Clock.currentTimeMillis;
        yield* client.StopTurn({ sessionId });
      }
    });
    const ended = () =>
      [...heldOf(updates).turns.values()].filter((turn) => turn.end !== null).length > index;
    yield* Effect.gen(function* () {
      while (!ended() && !(cutWhileStreaming && answering())) {
        updates.push(yield* Queue.take(received));
        yield* replyToEachOpenRequest();
        if (last && answering() && runningDuringTurn.length === 0) {
          runningDuringTurn = claudeProcesses();
        }
        yield* sendIntoWhenDue();
        yield* stopWhenDue();
      }
    }).pipe(Effect.timeout("3 minutes"), Effect.scoped);
    if (stopTurn || stopAfterSending) {
      leftAfterTurnStop = yield* awaitGone(runningWhenStopped);
      goneAfterTheStopMillis = yield* millisSinceIfNoneLeft(stoppedAt, leftAfterTurnStop);
    }
  }
  const runningPastTheNoticeWait = yield* afterTheLastTurn(
    client,
    sessionId,
    options,
    received,
    updates,
    replyToEachOpenRequest,
  );
  return {
    runningPastTheNoticeWait,
    updates,
    messageIds,
    sentIntoId,
    runningDuringTurn,
    runningWhenStopped,
    leftAfterTurnStop,
    goneAfterTheStopMillis,
    inWorkingFolderAtReplies,
  };
});
