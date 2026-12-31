import {
  emptyQueue,
  AnswerText,
  AskedQuestion,
  BackgroundTask,
  HarnessStarted,
  HarnessRequest,
  ItemSubagent,
  Permission,
  PickedOptions,
  Question,
  QuestionAnswers,
  QuestionOption,
  SessionItem,
  SessionItemId,
  ToolCall,
  Turn,
  TurnConversation,
  TurnEnd,
  TurnId,
  UserMessage,
} from "@dm-bench/core/shapes";
import type { ItemContent } from "@dm-bench/core/shapes";
import { DateTime } from "effect";
import { describe, expect, it } from "vite-plus/test";

import {
  openTaskOf,
  shownSession,
  turnRunning,
  unansweredFromNow,
  waitingRequests,
} from "./shown-session.ts";
import type { PendingMessage } from "./shown-session.ts";

const turnId = TurnId.make("a-turn");
const turn = (ended: boolean) =>
  new Turn({
    id: turnId,
    conversation: new TurnConversation({
      id: "a-conversation",
      harness: "a-harness",
      conversationId: null,
    }),
    startedAt: DateTime.makeUnsafe(0),
    end: ended
      ? new TurnEnd({ at: DateTime.makeUnsafe(9000), reason: "completed", message: null })
      : null,
    usage: null,
  });

const item = (
  id: string,
  position: number,
  content: ItemContent,
  subagent: ItemSubagent | null = null,
) =>
  new SessionItem({
    id: SessionItemId.make(id),
    rawId: null,
    turnId,
    closing: "completed",
    position,
    subagent,
    content,
  });

const message = item("the-message", 0, new UserMessage({ text: "Hello", sentBy: "window" }));
const agent = item(
  "the-agent",
  1,
  new ToolCall({ tool: "Agent", asked: "Look around", result: null, refused: false }),
);
const answer = item("the-answer", 2, new AnswerText({ text: "Done." }));
// A subagent that reports after the main agent's answer.
const late = item(
  "a-late-call",
  3,
  new ToolCall({ tool: "Bash", asked: "ls", result: "", refused: false }),
  new ItemSubagent({ id: SessionItemId.make("the-agent"), parent: null }),
);

const permission = (id: string, position: number, toolCall: string) =>
  new SessionItem({
    id: SessionItemId.make(id),
    rawId: null,
    turnId,
    closing: null,
    position,
    subagent: null,
    content: new HarnessRequest({
      request: new Permission({
        tool: "Write",
        asked: "notes.txt",
        toolCall: SessionItemId.make(toolCall),
        sentence: null,
        reason: null,
        blockedPath: null,
        offersAllowForSession: true,
        answer: null,
      }),
    }),
  });

const partsOfItsTurn = (items: ReadonlyArray<SessionItem>) => {
  const [, shown] = shownSession(
    { queue: emptyQueue, newestChange: 3, items, turns: [turn(true)] },
    [],
  );
  return shown?._tag === "Turn"
    ? { work: shown.work.map((row) => row.item.id), kept: shown.kept, answer: shown.answer }
    : undefined;
};

const startedTask = (closing: SessionItem["closing"]) =>
  new SessionItem({
    id: SessionItemId.make("the-task"),
    rawId: "a-task",
    turnId,
    closing,
    position: 2,
    subagent: null,
    content: new BackgroundTask({
      kind: "command",
      title: "Sleep a while",
      asked: "sleep 8",
      toolCall: SessionItemId.make("the-bash"),
      activity: null,
      endLine: null,
      ranForMillis: null,
      startedAt: null,
    }),
  });

const backgroundSubagent = (closing: SessionItem["closing"]) =>
  new SessionItem({
    id: SessionItemId.make("the-subagent-task"),
    rawId: "a-task",
    turnId,
    closing,
    position: 2,
    subagent: null,
    content: new BackgroundTask({
      kind: "subagent",
      title: "Write a file",
      asked: "Write a.txt",
      toolCall: SessionItemId.make("the-agent"),
      activity: null,
      endLine: closing === null ? null : "written",
      ranForMillis: null,
      startedAt: null,
    }),
  });

describe("what the session view shows", () => {
  it("shows a Turn as soon as it has started, before its Harness reported anything", () => {
    const shown = shownSession(
      { queue: emptyQueue, newestChange: 1, items: [message], turns: [turn(false)] },
      [],
    );

    expect(shown.map((entry) => [entry._tag, entry.id])).toEqual([
      ["Message", "the-message"],
      ["Turn", turnId],
    ]);
  });

  it("keeps the main agent's answer below the line when a subagent's work comes after it", () => {
    const [, shownTurn] = shownSession(
      {
        queue: emptyQueue,
        newestChange: 4,
        items: [message, agent, answer, late],
        turns: [turn(true)],
      },
      [],
    );

    expect(shownTurn?._tag === "Turn" ? shownTurn.answer.map((entry) => entry.id) : []).toEqual([
      "the-answer",
    ]);
    expect(
      shownTurn?._tag === "Turn"
        ? shownTurn.work.map((row) => [row.item.id, row.subagent.map((inner) => inner.item.id)])
        : [],
    ).toEqual([["the-agent", ["a-late-call"]]]);
  });

  it("shows a question the user answered in a Turn that ended apart from its work, marked with the subagent that asked, and not the tool call that asked", () => {
    const ofAgent = new ItemSubagent({ id: SessionItemId.make("the-agent"), parent: null });
    const asking = item(
      "the-asking-call",
      2,
      new ToolCall({ tool: "AskUserQuestion", asked: "Which drink?", result: "", refused: false }),
      ofAgent,
    );
    const question = item(
      "the-question",
      3,
      new HarnessRequest({
        request: new Question({
          questions: [
            new AskedQuestion({
              text: "Which drink?",
              header: "Drink",
              options: [new QuestionOption({ label: "Tea", description: "A cup of tea" })],
              multiSelect: false,
            }),
          ],
          toolCall: asking.id,
          answer: new QuestionAnswers({ answers: [new PickedOptions({ labels: ["Tea"] })] }),
        }),
      }),
      ofAgent,
    );
    const ended = item("the-end", 4, new AnswerText({ text: "Tea it is." }));
    const items = [message, agent, asking, question, ended];

    const [, running] = shownSession(
      { queue: emptyQueue, newestChange: 5, items, turns: [turn(false)] },
      [],
    );
    const [, finished] = shownSession(
      { queue: emptyQueue, newestChange: 5, items, turns: [turn(true)] },
      [],
    );

    expect(
      running?._tag === "Turn"
        ? running.work.map((row) => [row.item.id, row.subagent.map((inner) => inner.item.id)])
        : [],
    ).toEqual([
      ["the-agent", ["the-question"]],
      ["the-end", []],
    ]);
    expect(
      finished?._tag === "Turn"
        ? finished.kept.map((kept) => [kept.item.id, kept.subagentTask])
        : [],
    ).toEqual([["the-question", "Look around"]]);
    expect(
      finished?._tag === "Turn"
        ? finished.work.map((row) => [row.item.id, row.subagent.map((inner) => inner.item.id)])
        : [],
    ).toEqual([["the-agent", []]]);
  });

  it("leaves a question still open out of the work of a Turn that has ended", () => {
    const thought = item("the-thought", 1, new AnswerText({ text: "One question first." }));
    const question = new SessionItem({
      id: SessionItemId.make("the-question"),
      rawId: null,
      turnId,
      closing: null,
      position: 2,
      subagent: null,
      content: new HarnessRequest({
        request: new Question({
          questions: [],
          toolCall: SessionItemId.make("the-asking-call"),
          answer: null,
        }),
      }),
    });
    expect(partsOfItsTurn([message, thought, question])).toEqual({
      work: ["the-thought"],
      kept: [],
      answer: [],
    });
    expect(partsOfItsTurn([message, question])).toEqual({ work: [], kept: [], answer: [] });
  });

  it("shows a message sent into a running Turn among its work where it was sent, and keeps it in sight once the Turn ended and folded its work", () => {
    const tool = item(
      "the-tool",
      1,
      new ToolCall({ tool: "Bash", asked: "sleep 5", result: "", refused: false }),
    );
    const sentInto = item("sent-into", 2, new UserMessage({ text: "And then?", sentBy: "window" }));
    const ended = item("the-end", 3, new AnswerText({ text: "Done, and then this." }));
    const items = [message, tool, sentInto, ended];

    const running = shownSession(
      { queue: emptyQueue, newestChange: 4, items, turns: [turn(false)] },
      [],
    );
    const [, finished] = shownSession(
      { queue: emptyQueue, newestChange: 4, items, turns: [turn(true)] },
      [],
    );

    expect(running.map((entry) => [entry._tag, entry.id])).toEqual([
      ["Message", "the-message"],
      ["Turn", turnId],
    ]);
    const [, runningTurn] = running;
    expect(runningTurn?._tag === "Turn" ? runningTurn.work.map((row) => row.item.id) : []).toEqual([
      "the-tool",
      "sent-into",
      "the-end",
    ]);
    expect(finished?._tag === "Turn" ? finished.work.map((row) => row.item.id) : []).toEqual([
      "the-tool",
    ]);
    expect(finished?._tag === "Turn" ? finished.kept.map((kept) => kept.item.id) : []).toEqual([
      "sent-into",
    ]);
    expect(finished?._tag === "Turn" ? finished.answer.map((entry) => entry.id) : []).toEqual([
      "the-end",
    ]);
  });

  it("shows a permission on the row of the tool call it is about, and not as a row of its own; one whose tool call it does not hold stays a row", () => {
    const write = item(
      "the-write",
      1,
      new ToolCall({ tool: "Write", asked: "notes.txt", result: null, refused: false }),
    );
    const asked = permission("the-permission", 2, "the-write");
    const elsewhere = permission("another-permission", 3, "a-call-of-another-turn");
    const record = {
      queue: emptyQueue,
      newestChange: 4,
      items: [message, write, asked, elsewhere],
      turns: [turn(false)],
    };

    const [, running] = shownSession(record, []);

    expect(
      running?._tag === "Turn"
        ? running.work.map((row) => [row.item.id, row.permission?.id ?? null])
        : [],
    ).toEqual([
      ["the-write", "the-permission"],
      ["another-permission", null],
    ]);
    expect(waitingRequests(record).map((waiting) => waiting.id)).toEqual([
      "the-permission",
      "another-permission",
    ]);
  });

  it("draws a Background Task in the place of the tool call that started it, and keeps it in sight once its Turn ended, running and ended", () => {
    const bash = item(
      "the-bash",
      1,
      new ToolCall({ tool: "Bash", asked: "sleep 8", result: "started", refused: false }),
    );
    const ended = (closing: SessionItem["closing"]) => {
      const [, shown] = shownSession(
        {
          queue: emptyQueue,
          newestChange: 4,
          items: [
            message,
            bash,
            startedTask(closing),
            item("the-answer", 3, new AnswerText({ text: "Done." })),
          ],
          turns: [turn(true)],
        },
        [],
      );
      return shown?._tag === "Turn"
        ? {
            work: shown.work.map((row) => row.item.id),
            kept: shown.kept.map((kept) => kept.item.id),
            answer: shown.answer.map((entry) => entry.id),
          }
        : undefined;
    };

    expect(ended(null)).toEqual({ work: [], kept: ["the-task"], answer: ["the-answer"] });
    expect(ended("completed")).toEqual({ work: [], kept: ["the-task"], answer: ["the-answer"] });
  });

  it("shows a Turn the Harness started by itself after the Turn before it before it holds an item, with the Background Task that opened it", () => {
    const task = new SessionItem({
      id: SessionItemId.make("the-task"),
      rawId: "a-task",
      turnId,
      closing: "completed",
      position: 1,
      subagent: null,
      content: new BackgroundTask({
        kind: "command",
        title: "Sleep a while",
        asked: "sleep 8",
        toolCall: null,
        activity: null,
        endLine: "It ended.",
        ranForMillis: null,
        startedAt: null,
      }),
    });
    const later = new Turn({
      id: TurnId.make("a-later-turn"),
      conversation: turn(false).conversation,
      startedAt: DateTime.makeUnsafe(10_000),
      end: null,
      usage: null,
      harnessStarted: new HarnessStarted({ task: task.id }),
    });

    const shown = shownSession(
      { queue: emptyQueue, newestChange: 3, items: [message, task], turns: [turn(true), later] },
      [],
    );

    expect(shown.map((entry) => [entry._tag, entry.id])).toEqual([
      ["Message", "the-message"],
      ["Turn", turnId],
      ["Turn", "a-later-turn"],
    ]);
    expect(shown[2]?._tag === "Turn" ? shown[2].openedBy?.id : undefined).toBe("the-task");

    const sentInto = new SessionItem({
      id: SessionItemId.make("sent-into-it"),
      rawId: null,
      turnId: later.id,
      closing: null,
      position: 2,
      subagent: null,
      content: new UserMessage({ text: "And then?", sentBy: "window" }),
    });
    const withMessage = shownSession(
      {
        queue: emptyQueue,
        newestChange: 4,
        items: [message, task, sentInto],
        turns: [turn(true), later],
      },
      [],
    );
    expect(withMessage.map((entry) => [entry._tag, entry.id])).toEqual([
      ["Message", "the-message"],
      ["Turn", turnId],
      ["Turn", "a-later-turn"],
    ]);
    expect(
      withMessage[2]?._tag === "Turn" ? withMessage[2].work.map((row) => row.item.id) : [],
    ).toEqual(["sent-into-it"]);
  });

  it("shows a background subagent's own rows on its task's card, running and once its Turn ended, its report once only, and names its task for a request it opened", () => {
    const ofTheSubagent = new ItemSubagent({ id: SessionItemId.make("the-agent"), parent: null });
    const write = item(
      "the-write",
      4,
      new ToolCall({ tool: "Write", asked: "a.txt", result: null, refused: false }),
      ofTheSubagent,
    );
    const report = item("the-report", 5, new AnswerText({ text: "written" }), ofTheSubagent);
    const open = permission("the-request", 6, "the-write");
    const asked = SessionItem.make({
      id: open.id,
      rawId: open.rawId,
      turnId: open.turnId,
      closing: open.closing,
      position: open.position,
      subagent: ofTheSubagent,
      content: open.content,
    });
    const shownOf = (closing: SessionItem["closing"], ended: boolean) => {
      const items = [message, agent, backgroundSubagent(closing), answer, write, report];
      const [, shown] = shownSession(
        { queue: emptyQueue, newestChange: 6, items, turns: [turn(ended)] },
        [],
      );
      if (shown?._tag !== "Turn") {
        return undefined;
      }
      const onTheCard = ended
        ? shown.kept.find((kept) => kept.item.id === "the-subagent-task")?.rows
        : shown.work.find((row) => row.item.id === "the-subagent-task")?.subagent;
      return {
        work: shown.work.map((row) => row.item.id),
        onTheCard: onTheCard?.map((row) => row.item.id),
      };
    };
    const record = {
      queue: emptyQueue,
      newestChange: 6,
      items: [message, agent, backgroundSubagent(null), write, asked],
      turns: [turn(true)],
    };

    expect(shownOf(null, false)).toEqual({
      work: ["the-subagent-task", "the-answer"],
      onTheCard: ["the-write", "the-report"],
    });
    expect(shownOf(null, true)).toEqual({ work: [], onTheCard: ["the-write", "the-report"] });
    expect(shownOf("completed", true)).toEqual({ work: [], onTheCard: ["the-write"] });
    expect(openTaskOf(record, asked)?.item.id).toBe("the-subagent-task");
    expect(openTaskOf(record, permission("another-request", 7, "the-write"))).toBeUndefined();
  });
});

const pendingOf = (id: string): PendingMessage => ({
  id: SessionItemId.make(id),
  text: id,
  images: [],
  goesTo: "conversation",
});

const recordOf = (items: ReadonlyArray<SessionItem>, turns: ReadonlyArray<Turn>) => ({
  queue: emptyQueue,
  newestChange: items.length,
  items,
  turns,
});

const idsShown = (...shown: Parameters<typeof shownSession>) =>
  shownSession(...shown).map(({ id }) => id);

describe("a sent message that the Host has not answered", () => {
  const nothingYet = recordOf([], []);
  const oneTurn = recordOf([message, answer], [turn(true)]);
  const laterTurn = TurnId.make("a-later-turn");
  const twoTurns = recordOf(
    [
      ...oneTurn.items,
      SessionItem.make({
        id: SessionItemId.make("a-later-message"),
        rawId: null,
        turnId: laterTurn,
        closing: "completed",
        position: 9,
        subagent: null,
        content: new UserMessage({ text: "Later", sentBy: "window" }),
      }),
    ],
    [turn(true)],
  );

  it("no longer counts as on its way once its wait is over, and is shown as an ordinary message", () => {
    const sending = pendingOf("sent");
    const unanswered = unansweredFromNow(oneTurn, sending);
    const lastOf = (one: PendingMessage) => shownSession(oneTurn, [one]).at(-1);

    expect(turnRunning(oneTurn, [sending])).toBe(true);
    expect(lastOf(sending)).toMatchObject({ id: "sent", state: "sending" });
    expect(turnRunning(oneTurn, [unanswered])).toBe(false);
    expect(lastOf(unanswered)).toMatchObject({ id: "sent", state: "saved" });
  });

  it("keeps its place before what is saved after it, those on their way last", () => {
    const first = unansweredFromNow(nothingYet, pendingOf("first"));
    const second = unansweredFromNow(oneTurn, pendingOf("second"));
    const third = unansweredFromNow(oneTurn, pendingOf("third"));
    const pending = [first, second, pendingOf("on-its-way"), third];

    expect(idsShown(twoTurns, pending)).toEqual([
      "first",
      message.id,
      turnId,
      "second",
      "third",
      "a-later-message",
      laterTurn,
      "on-its-way",
    ]);
    expect(unansweredFromNow(twoTurns, second)).toBe(second);
  });

  it("is last when the Session Record was not held as its wait ended", () => {
    const unanswered = unansweredFromNow(undefined, pendingOf("sent"));

    expect(idsShown(undefined, [unanswered])).toEqual(["sent"]);
    expect(idsShown(oneTurn, [unanswered]).at(-1)).toBe("sent");
  });

  it("is the saved message alone once the Session Record holds it", () => {
    const unanswered = unansweredFromNow(nothingYet, pendingOf(message.id));

    expect(idsShown(oneTurn, [unanswered])).toEqual([message.id, turnId]);
  });
});
