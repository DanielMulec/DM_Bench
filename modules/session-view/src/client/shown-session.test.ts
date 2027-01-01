import {
  emptyQueue,
  AnswerText,
  AnswerUnconfirmed,
  Approve,
  AskedQuestion,
  BackgroundTask,
  Compaction,
  HarnessStarted,
  HarnessRequest,
  ItemSubagent,
  Permission,
  PickedOptions,
  PlanApproval,
  Question,
  QuestionAnswers,
  QuestionOption,
  SessionItem,
  SessionItemId,
  Thinking,
  TodoList,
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
  openTasksOf,
  shownSession,
  turnRunning,
  unansweredFromNow,
  waitingRequests,
} from "./shown-session.ts";
import type { PendingMessage, WorkRow } from "./shown-session.ts";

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

const said = (id: string, position: number, subagent: ItemSubagent | null = null) =>
  item(id, position, new AnswerText({ text: id }), subagent);
const called = (id: string, position: number, subagent: ItemSubagent | null = null) =>
  item(
    id,
    position,
    new ToolCall({ tool: "Bash", asked: "ls", result: "", refused: false }),
    subagent,
  );
const thought = (id: string, position: number) => item(id, position, new Thinking({ text: id }));
const ofTheAgent = new ItemSubagent({ id: agent.id, parent: null });
const question = (
  position: number,
  answer: QuestionAnswers | null,
  subagent: ItemSubagent | null = null,
) =>
  item(
    "the-question",
    position,
    new HarnessRequest({
      request: new Question({
        questions: [],
        toolCall: SessionItemId.make("the-asking-call"),
        answer,
      }),
    }),
    subagent,
  );
const answeredQuestion = (position: number, subagent: ItemSubagent | null = null) =>
  question(position, new QuestionAnswers({ answers: [] }), subagent);
const plan = (position: number) =>
  item(
    "the-plan",
    position,
    new HarnessRequest({
      request: new PlanApproval({
        plan: "Do it.",
        toolCall: SessionItemId.make("the-planning-call"),
        answer: new Approve({}),
      }),
    }),
  );
const unconfirmed = (position: number) =>
  item("unconfirmed", position, new AnswerUnconfirmed({ request: agent.id }));
const compaction = (position: number) =>
  item(
    "the-compaction",
    position,
    new Compaction({ by: "harness", tokensBefore: null, tokensAfter: null }),
  );
const todos = (id: string, position: number) => item(id, position, new TodoList({ todos: [] }));
const sentIn = (position: number) =>
  item("sent-in", position, new UserMessage({ text: "And then?", sentBy: "window" }));

const idsIn = (shown: ReturnType<typeof shownSession>[number] | undefined) =>
  shown?._tag === "Turn"
    ? {
        work: shown.work.map((row) => row.item.id),
        kept: shown.kept.map((kept) => kept.item.id),
        answer: shown.answer.map((entry) => entry.id),
      }
    : undefined;

const turnOf = (items: ReadonlyArray<SessionItem>, shownAs: Turn) =>
  idsIn(shownSession(recordOf([message, ...items], [shownAs]), [])[1]);

interface EndedTurn {
  readonly name: string;
  readonly items: ReadonlyArray<SessionItem>;
  readonly work: ReadonlyArray<string>;
  readonly kept?: ReadonlyArray<string>;
  readonly answer: ReadonlyArray<string>;
}

describe("the answer of a Turn that has ended", () => {
  const cases: ReadonlyArray<EndedTurn> = [
    {
      name: "stays in sight when tool calls, a todo list and thinking follow it, which fold with the work before it, in their order",
      items: [
        called("before", 1),
        said("answer", 2),
        called("after", 3),
        todos("list", 4),
        thought("afterthought", 5),
      ],
      work: ["before", "after", "list", "afterthought"],
      answer: ["answer"],
    },
    {
      name: "is its last text alone when a tool call stands before it, also where work follows",
      items: [said("earlier", 1), called("between", 2), said("answer", 3), called("after", 4)],
      work: ["earlier", "between", "after"],
      answer: ["answer"],
    },
    {
      name: "is two texts in a row, in their order, also where work follows",
      items: [called("before", 1), said("first", 2), said("second", 3), called("after", 4)],
      work: ["before", "after"],
      answer: ["first", "second"],
    },
    {
      name: "holds the texts on both sides of thinking, which folds",
      items: [said("first", 1), thought("between", 2), said("second", 3)],
      work: ["between"],
      answer: ["first", "second"],
    },
    {
      name: "holds the texts on both sides of a Background Task, which stays in sight",
      items: [said("first", 1), startedTask("completed"), said("second", 3)],
      work: [],
      kept: ["the-task"],
      answer: ["first", "second"],
    },
    {
      name: "holds the texts on both sides of an answer that was not confirmed, which stays in sight",
      items: [said("first", 1), unconfirmed(2), said("second", 3)],
      work: [],
      kept: ["unconfirmed"],
      answer: ["first", "second"],
    },
    {
      name: "holds the texts on both sides of a subagent's text and tool call, which fold",
      items: [
        agent,
        said("first", 2),
        said("the-subagents", 3, ofTheAgent),
        called("its-call", 4, ofTheAgent),
        said("second", 5),
      ],
      work: [agent.id],
      answer: ["first", "second"],
    },
    {
      name: "holds the texts on both sides of a subagent's answered question, which stays in sight",
      items: [agent, said("first", 2), answeredQuestion(3, ofTheAgent), said("second", 4)],
      work: [agent.id],
      kept: ["the-question"],
      answer: ["first", "second"],
    },
    {
      name: "begins after a todo list between two texts",
      items: [said("first", 1), todos("between", 2), said("second", 3)],
      work: ["first", "between"],
      answer: ["second"],
    },
    {
      name: "begins after a compaction between two texts, which stays in sight",
      items: [said("first", 1), compaction(2), said("second", 3)],
      work: ["first"],
      kept: ["the-compaction"],
      answer: ["second"],
    },
    {
      name: "stays in sight when a compaction follows it",
      items: [said("answer", 1), compaction(2)],
      work: [],
      kept: ["the-compaction"],
      answer: ["answer"],
    },
    {
      name: "begins after a message sent into the Turn",
      items: [said("first", 1), sentIn(2), said("second", 3), called("after", 4)],
      work: ["first", "after"],
      kept: ["sent-in"],
      answer: ["second"],
    },
    {
      name: "is none when only work follows a message sent into the Turn, and the text before it folds",
      items: [said("first", 1), sentIn(2), called("after", 3)],
      work: ["first", "after"],
      kept: ["sent-in"],
      answer: [],
    },
    {
      name: "begins after an answered question",
      items: [said("first", 1), answeredQuestion(2), said("second", 3), called("after", 4)],
      work: ["first", "after"],
      kept: ["the-question"],
      answer: ["second"],
    },
    {
      name: "is none when only work follows an answered question, and the text before it folds",
      items: [said("first", 1), answeredQuestion(2), called("after", 3)],
      work: ["first", "after"],
      kept: ["the-question"],
      answer: [],
    },
    {
      name: "is none when its only text stands between an answered question and a message sent in",
      items: [answeredQuestion(1), said("between", 2), sentIn(3), called("after", 4)],
      work: ["between", "after"],
      kept: ["the-question", "sent-in"],
      answer: [],
    },
    {
      name: "is none when only work follows an answered plan, and the text before it folds",
      items: [said("first", 1), plan(2), called("after", 3)],
      work: ["first", "after"],
      kept: ["the-plan"],
      answer: [],
    },
    {
      name: "is none when the Turn ended on a question nobody answered, and the text before it folds",
      items: [said("first", 1), question(2, null)],
      work: ["first", "the-question"],
      answer: [],
    },
    {
      name: "is none when a subagent alone wrote text",
      items: [agent, said("the-subagents", 2, ofTheAgent)],
      work: [agent.id],
      answer: [],
    },
    {
      name: "is none when it holds no text at all",
      items: [called("only", 1)],
      work: ["only"],
      answer: [],
    },
  ];

  for (const { answer, items, kept = [], name, work } of cases) {
    it(name, () => {
      expect(turnOf(items, turn(true))).toEqual({ work, kept, answer });
    });
  }

  it("is never a text without a word in it, which parts no two texts either and stands nowhere once the Turn has ended", () => {
    for (const text of ["", " \n\n"]) {
      const blank = (position: number) => item("blank", position, new AnswerText({ text }));

      expect(turnOf([said("answer", 1), called("after", 2), blank(3)], turn(true))).toEqual({
        work: ["after"],
        kept: [],
        answer: ["answer"],
      });
      expect(turnOf([said("first", 1), blank(2), said("second", 3)], turn(true))).toEqual({
        work: [],
        kept: [],
        answer: ["first", "second"],
      });
      expect(turnOf([blank(1)], turn(true))).toEqual({ work: [], kept: [], answer: [] });
      expect(turnOf([blank(1)], turn(false))).toEqual({ work: ["blank"], kept: [], answer: [] });
    }
  });

  it("is found by the same rule when the Turn failed or was stopped, whose end stays with it", () => {
    for (const reason of ["failed", "interrupted"] as const) {
      const end = new TurnEnd({ at: DateTime.makeUnsafe(9000), reason, message: "It broke." });
      const ended = new Turn({
        id: turnId,
        conversation: turn(false).conversation,
        startedAt: DateTime.makeUnsafe(0),
        end,
        usage: null,
      });
      const items = [said("earlier", 1), called("between", 2), said("answer", 3), called("on", 4)];

      const shown = shownSession(recordOf([message, ...items], [ended]), [])[1];

      expect(idsIn(shown)).toEqual({
        work: ["earlier", "between", "on"],
        kept: [],
        answer: ["answer"],
      });
      expect(shown?._tag === "Turn" ? shown.turn?.end : undefined).toEqual(end);
    }
  });

  it("is none while the Turn runs, which folds nothing", () => {
    const items = [said("first", 1), sentIn(2), said("second", 3), called("after", 4)];

    expect(turnOf(items, turn(false))).toEqual({
      work: ["first", "sent-in", "second", "after"],
      kept: [],
      answer: [],
    });
  });
});

const rowIds = (rows: ReadonlyArray<WorkRow> | undefined) => rows?.map((row) => row.item.id);
const shownTurnOf = (ended: boolean, items: ReadonlyArray<SessionItem>) => {
  const [, shown] = shownSession(
    { queue: emptyQueue, newestChange: 7, items, turns: [turn(ended)] },
    [],
  );
  return shown?._tag === "Turn" ? shown : undefined;
};

describe("a Background Task a subagent started", () => {
  const ofTheSubagent = new ItemSubagent({ id: SessionItemId.make("the-agent"), parent: null });
  const call = item(
    "the-bash",
    4,
    new ToolCall({ tool: "Bash", asked: "sleep 8", result: "", refused: false }),
    ofTheSubagent,
  );
  const read = item(
    "the-read",
    5,
    new ToolCall({ tool: "Read", asked: "notes.txt", result: "", refused: false }),
    ofTheSubagent,
  );
  const unowned = startedTask(null);
  const task = new SessionItem({
    id: unowned.id,
    rawId: unowned.rawId,
    turnId,
    closing: null,
    position: 6,
    subagent: ofTheSubagent,
    content: unowned.content,
  });
  it("stands on the card of the background subagent that started it, in the place of its tool call, while the Turn runs and once it ended", () => {
    const items = [message, agent, backgroundSubagent("completed"), answer, call, read, task];
    const running = shownTurnOf(false, items);
    const ended = shownTurnOf(true, items);

    expect(rowIds(running?.work)).toEqual(["the-subagent-task", "the-answer"]);
    expect(rowIds(running?.work[0]?.subagent)).toEqual(["the-task", "the-read"]);
    expect(rowIds(ended?.work)).toEqual([]);
    expect(ended?.kept.map((kept) => kept.item.id)).toEqual(["the-subagent-task"]);
    expect(rowIds(ended?.kept[0]?.rows)).toEqual(["the-task", "the-read"]);
  });

  it("stands under the tool call of the subagent the Turn waited for, and folds with it", () => {
    const ended = shownTurnOf(true, [message, agent, call, read, answer, task]);

    expect(rowIds(ended?.work)).toEqual(["the-agent"]);
    expect(rowIds(ended?.work[0]?.subagent)).toEqual(["the-task", "the-read"]);
    expect(ended?.kept).toEqual([]);
  });

  it("stays in sight by itself where the Session does not show its subagent", () => {
    const ended = shownTurnOf(true, [message, answer, task]);

    expect(rowIds(ended?.work)).toEqual([]);
    expect(ended?.kept.map((kept) => kept.item.id)).toEqual(["the-task"]);
  });

  it("is among the open tasks beside the others, in the order they started", () => {
    const record = {
      queue: emptyQueue,
      newestChange: 7,
      items: [message, agent, backgroundSubagent(null), call, task],
      turns: [turn(true)],
    };

    expect(openTasksOf(record).map((open) => open.item.id)).toEqual([
      "the-subagent-task",
      "the-task",
    ]);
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
