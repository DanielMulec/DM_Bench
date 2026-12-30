/**
 * The translation of Claude Code's messages where the recordings show no case of their own:
 * real recorded messages, with what a case changes taken out of them.
 */
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import type { HarnessReport } from "@dm-bench/core/host";
import {
  Allow,
  ChangedLine,
  ChangeHunk,
  FileChange,
  SessionItemId,
  Todo,
} from "@dm-bench/core/shapes";
import { assert, describe, it } from "@effect/vitest";
import { randomUUID } from "node:crypto";
import type { UUID } from "node:crypto";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

import { detailLimit } from "./permission-detail.ts";
import { readRecording } from "./recordings.ts";
import { isMessage } from "./replay/format.ts";
import { noteOf, resultThat, wordsOfAFailedResult } from "./test-support/hand-overs.ts";
import { Translation } from "./translation.ts";
import type { ToolAsk } from "./translation.ts";
import { takenAs } from "./translation/untaken-messages.ts";

const delivered = (name: string): ReadonlyArray<SDKMessage> =>
  readRecording(name).flatMap((entry) => ("out" in entry ? [entry.out] : []));

const queryOf = (name: string, which: "first" | "last"): ReadonlyArray<SDKMessage> => {
  const all = delivered(name);
  const inits = all.flatMap((message, index) =>
    message.type === "system" && message.subtype === "init" ? [index] : [],
  );
  const start = (which === "first" ? inits[0] : inits.at(-1)) ?? 0;
  const next = inits.find((index) => index > start) ?? all.length;
  return all.slice(start, next);
};

const turnEnd = (reports: ReadonlyArray<HarnessReport>) =>
  reports.find((report) => report._tag === "TurnEnded");

const translated = (messages: ReadonlyArray<SDKMessage>, resumed: boolean) => {
  const translation = new Translation("a-message", resumed, [], () => 0);
  return messages.flatMap((message) => translation.read(message));
};

const toolCallsIn = (reports: ReadonlyArray<HarnessReport>) =>
  new Map(
    reports.flatMap((report) =>
      report._tag === "ItemReported" && report.content._tag === "ToolCall"
        ? [[report.content.tool, report] as const]
        : [],
    ),
  );

const enterPlanModeAsked = (reports: ReadonlyArray<HarnessReport>) => {
  const call = toolCallsIn(reports).get("EnterPlanMode");
  return call?._tag === "ItemReported" && call.content._tag === "ToolCall"
    ? call.content.asked
    : undefined;
};

const holdsToolResult = (message: SDKMessage) =>
  message.type === "user" &&
  typeof message.message.content !== "string" &&
  message.message.content.some((block) => block.type === "tool_result");

const copyOf = (id: UUID): SDKMessage => ({
  type: "user",
  message: { role: "user", content: "Hello." },
  parent_tool_use_id: null,
  uuid: id,
  session_id: "",
  isReplay: true,
});

/**
 * A Turn that ended so, of whose messages, `ids`, Claude Code has told nothing: a completed one has
 * its first alone, since it would wait for a further one.
 */
const turnThat = (ends: "completed" | "failed" | "interrupted") => {
  const ids = ends === "completed" ? [randomUUID()] : [randomUUID(), randomUUID()];
  const [first = "", further] = ids;
  const translation = new Translation(first, false, [], () => 0);
  if (further !== undefined) {
    translation.handedIn(further);
  }
  if (ends === "interrupted") {
    translation.stopped();
  }
  const end = turnEnd(translation.read(resultThat(ends === "failed" ? "failed" : "completed")));
  assert.strictEqual(end?._tag === "TurnEnded" ? end.reason : undefined, ends);
  return { ids, translation };
};

/** A next Turn whose message Claude Code has not read, with a failed result given before. */
const keptBack = () => {
  const id = randomUUID();
  const translation = new Translation(randomUUID(), false, [], () => 0);
  translation.read(resultThat("completed"));
  translation.turnHandedIn(id);
  assert.deepStrictEqual(translation.read(resultThat("failed"), true), []);
  assert.isFalse(translation.idle);
  return { id, translation };
};

describe("the translation of Claude Code's messages", () => {
  it("leaves a resumed Turn's other work unknown when Claude Code gives only figures that carry earlier Turns", () => {
    const messages = queryOf("second-turn", "last").map((message) => {
      if (message.type !== "result") {
        return message;
      }
      const { model_usage_since_last_result: _sinceLast, ...withoutSinceLast } =
        message as typeof message & {
          readonly model_usage_since_last_result?: unknown;
        };
      return withoutSinceLast;
    });

    const end = turnEnd(translated(messages, true));

    assert.strictEqual(end?._tag === "TurnEnded" ? end.usage?.otherTokens : undefined, null);
    assert.deepStrictEqual(end?._tag === "TurnEnded" ? end.usage?.models : undefined, [
      "claude-haiku-5-5",
    ]);
    assert.strictEqual(end?._tag === "TurnEnded" ? end.usage?.cacheWriteTokens : undefined, 52);
  });

  it("ends a Turn whose error result names no error in the words of the error message Claude Code made up", () => {
    const messages = queryOf("failing-turn", "first").map((message): SDKMessage => {
      if (message.type !== "result" || message.subtype !== "success") {
        return message;
      }
      const { result: _result, is_error: _isError, ...rest } = message;
      return { ...rest, subtype: "error_during_execution" as const, is_error: true, errors: [] };
    });

    const end = turnEnd(translated(messages, false));

    assert.deepStrictEqual(end?._tag === "TurnEnded" ? [end.reason, end.message] : undefined, [
      "failed",
      "Not logged in · Please run /login",
    ]);
  });

  it("names no stop reason for a Turn that failed for a reason the interface has no notice for", () => {
    const messages = queryOf("usage-limit", "first").flatMap(
      (message): ReadonlyArray<SDKMessage> => {
        if (message.type === "rate_limit_event") {
          return [];
        }
        return message.type === "assistant"
          ? [{ ...message, error: "server_error" as const }]
          : [message];
      },
    );

    const end = turnEnd(translated(messages, false));

    assert.deepStrictEqual(
      end?._tag === "TurnEnded" ? [end.reason, end.message, end.stopReason] : undefined,
      ["failed", "You've hit your limit · resets 3pm (Asia/Tokyo)", null],
    );
  });

  it("reads a usage limit only from a report that it rejects the account", () => {
    const messages = queryOf("usage-limit", "first").map((message): SDKMessage =>
      message.type === "rate_limit_event"
        ? {
            ...message,
            rate_limit_info: { ...message.rate_limit_info, status: "allowed_warning" as const },
          }
        : message,
    );

    const end = turnEnd(translated(messages, false));

    assert.deepStrictEqual(end?._tag === "TurnEnded" ? [end.reason, end.stopReason] : undefined, [
      "failed",
      null,
    ]);
  });

  it("reads a failed sign-in only from the main agent's error message", () => {
    const messages = queryOf("failing-turn", "first").flatMap(
      (message): ReadonlyArray<SDKMessage> =>
        message.type === "assistant"
          ? [
              { ...message, parent_tool_use_id: "a-subagent" },
              { ...message, error: "server_error" as const },
            ]
          : [message],
    );

    const end = turnEnd(translated(messages, false));

    assert.deepStrictEqual(end?._tag === "TurnEnded" ? [end.reason, end.stopReason] : undefined, [
      "failed",
      null,
    ]);
  });

  it("keeps a usage limit that rejected the account through a later report of its limits, as a recording, which keeps only the rejection, plays it", () => {
    const messages = queryOf("usage-limit", "first").flatMap((message): ReadonlyArray<SDKMessage> =>
      message.type === "rate_limit_event"
        ? [message, { ...message, rate_limit_info: { status: "allowed" as const } }]
        : [message],
    );

    const end = turnEnd(translated(messages, false));

    assert.deepStrictEqual(
      end?._tag === "TurnEnded" ? end.stopReason?._tag : undefined,
      "UsageLimit",
    );
  });

  it("takes a message handed in that gave no copy back once a result names it as consumed, as Claude Code does for a message of blank text", () => {
    const all = delivered("message-at-finish");
    const replays = all.flatMap((message) =>
      message.type === "user" && "isReplay" in message && message.isReplay ? [message] : [],
    );
    const [first, handed] = replays;
    const translation = new Translation(first?.uuid ?? "", false, [], () => 0);
    translation.handedIn(handed?.uuid ?? "");

    const reports = all
      .filter((message) => message !== handed)
      .flatMap((message) => translation.read(message));

    const taken = reports.flatMap((report, place) =>
      report._tag === "MessageTaken" ? [[report.id, place] as const] : [],
    );
    const ends = reports.flatMap((report, place) => (report._tag === "TurnEnded" ? [place] : []));
    assert.deepStrictEqual(
      taken.map(([id]): string => id),
      [first?.uuid ?? "", handed?.uuid ?? ""],
    );
    // Taken before the end of the work that took it.
    assert.isBelow(taken[1]?.[1] ?? Infinity, ends[1] ?? -1);
  });

  describe("after the end of its Turn", () => {
    for (const how of ["completed", "failed", "interrupted"] as const) {
      it(`which was ${how}, still tells of each message what became of it, once, and ends nothing`, () => {
        const [dropping, taking] = [turnThat(how), turnThat(how)];

        for (const id of dropping.ids) {
          assert.deepStrictEqual(dropping.translation.read(noteOf(id, "cancelled")), [
            { _tag: "MessageNeverRead", id: SessionItemId.make(id), streamEnds: false },
          ]);
          assert.deepStrictEqual(dropping.translation.read(noteOf(id, "cancelled")), []);
        }
        for (const id of taking.ids) {
          assert.deepStrictEqual(taking.translation.read(copyOf(id)), [
            { _tag: "MessageTaken", id: SessionItemId.make(id), rawId: id },
          ]);
        }
      });

      it(`which was ${how}, still takes a late result as the word that its messages were taken, once, and as no end`, () => {
        const { ids, translation } = turnThat(how);

        const late = translation.read(resultThat("completed", ids));
        const again = translation.read(resultThat("completed", ids));

        assert.deepStrictEqual(late, ids.map(takenAs));
        assert.deepStrictEqual(again, []);
        assert.isTrue(translation.idle);
      });

      it(`which was ${how}, tells nothing of one that Claude Code had started on`, () => {
        const { ids, translation } = turnThat(how);
        for (const id of ids) {
          assert.deepStrictEqual(translation.read(noteOf(id, "started")), []);
          assert.deepStrictEqual(translation.read(noteOf(id, "discarded")), []);
        }
      });
    }

    it("tells also once the next Turn runs, by a result that is no end of that one, nor its usage", () => {
      const [first, further, next] = [randomUUID(), randomUUID(), randomUUID()];
      const translation = new Translation(first, false, [], () => 0);
      translation.handedIn(further);
      translation.read(copyOf(first));
      translation.read(resultThat("failed"));
      translation.turnHandedIn(next);

      const ofTheTaken = translation.read(resultThat("failed", [first]));
      const ofBoth = translation.read(resultThat("completed", [first, further]));
      const stillRuns = !translation.idle;
      const own = translation.read(resultThat("completed", [next]));

      assert.deepStrictEqual([ofTheTaken, ofBoth], [[], [takenAs(further)]]);
      assert.isTrue(stillRuns);
      assert.deepStrictEqual(
        own.map(({ _tag }) => _tag),
        ["MessageTaken", "TurnEnded"],
      );
      assert.isTrue(translation.idle);
    });

    it("tells also while a Turn of Claude Code's own runs, by a result that does not end that one, whose own result does", () => {
      const { ids, translation } = turnThat("failed");
      const [init] = queryOf("plain-text-answer", "first");
      const begun = translation.read(init ?? assert.fail("The recording holds no start."));

      const late = translation.read(resultThat("completed", ids));
      const stillRuns = !translation.idle;
      const own = translation.read(resultThat("completed"));

      assert.deepStrictEqual(
        begun.map(({ _tag }) => _tag),
        ["TurnStarted"],
      );
      assert.deepStrictEqual(late, ids.map(takenAs));
      assert.isTrue(stillRuns);
      assert.deepStrictEqual(
        own.map(({ _tag }) => _tag),
        ["TurnEnded"],
      );
      assert.isTrue(translation.idle);
    });

    it("also once the next Turn runs, which goes on", () => {
      const ids = [randomUUID(), randomUUID()] as const;
      const translation = new Translation(ids[0], false, [], () => 0);
      translation.handedIn(ids[1]);
      translation.read(resultThat("failed"));
      translation.turnHandedIn(randomUUID());

      const reports = ids.flatMap((id) => translation.read(noteOf(id, "refused")));

      assert.deepStrictEqual(
        reports.map(({ _tag }) => _tag),
        ["MessageNeverRead", "MessageNeverRead"],
      );
      assert.isFalse(translation.idle);
    });
  });

  describe("a failed result that names no message, before Claude Code read the one the Turn starts with", () => {
    it("does not end the Turn once Claude Code takes the message, which its own result ends", () => {
      const { id, translation } = keptBack();

      const taken = translation.read(copyOf(id));
      const atTheEnd = translation.queryEnded(false);
      const own = translation.read(resultThat("completed", [id]));

      assert.deepStrictEqual(taken, [takenAs(id)]);
      assert.deepStrictEqual(atTheEnd, []);
      assert.strictEqual(turnEnd(own)?._tag === "TurnEnded" && own.length, 1);
    });

    it("tells nothing once Claude Code read the message, also with no word of it", () => {
      const { translation } = keptBack();

      assert.deepStrictEqual(translation.queryEnded(false), []);
    });

    it("ends the Turn once the query has ended, once", () => {
      const { translation } = keptBack();

      const end = turnEnd(translation.queryEnded(true));

      assert.deepStrictEqual(end?._tag === "TurnEnded" ? [end.reason, end.message] : undefined, [
        "failed",
        wordsOfAFailedResult,
      ]);
      assert.deepStrictEqual(translation.queryEnded(true), []);
    });

    it("gives its words to the end of a Turn whose message Claude Code then drops", () => {
      const { id, translation } = keptBack();

      const reports = translation.read(noteOf(id, "refused"));
      const end = turnEnd(reports);

      assert.strictEqual(reports[0]?._tag, "MessageNeverRead");
      assert.strictEqual(end?._tag === "TurnEnded" ? end.message : null, wordsOfAFailedResult);
      assert.deepStrictEqual(translation.queryEnded(true), []);
    });

    it("does not count once the user stopped the Turn, which is interrupted", () => {
      const { translation } = keptBack();
      translation.stopped();

      const end = turnEnd(translation.queryEnded(true));

      assert.strictEqual(end?._tag === "TurnEnded" ? end.reason : null, "interrupted");
    });
  });

  it("closes a tool call whose error result comes after the user's stop as interrupted, and one with no stop before it as failed", () => {
    // Claude Code answered the Bash call the stop cut short with an error result.
    const messages = queryOf("message-not-taken", "first");
    const toolResultAt = messages.findIndex(holdsToolResult);
    const stoppedTranslation = new Translation("a-message", false, [], () => 0);

    const stopped = messages.flatMap((message, place) => {
      if (place === toolResultAt) {
        stoppedTranslation.stopped();
      }
      return stoppedTranslation.read(message);
    });
    const unstopped = translated(messages, false);

    assert.isAbove(toolResultAt, 0);
    assert.strictEqual(toolCallsIn(stopped).get("Bash")?.closing, "interrupted");
    assert.strictEqual(toolCallsIn(unstopped).get("Bash")?.closing, "failed");
  });

  it("tells nothing of what a tool was asked when its input has no entries, and its input as written when no entry holds text", () => {
    const messages = delivered("plan-without-plan");
    const withCount = messages.map((message): SDKMessage =>
      message.type === "assistant"
        ? {
            ...message,
            message: {
              ...message.message,
              content: message.message.content.map((block) =>
                block.type === "tool_use" && block.name === "EnterPlanMode"
                  ? { ...block, input: { count: 3 } }
                  : block,
              ),
            },
          }
        : message,
    );

    assert.strictEqual(enterPlanModeAsked(translated(messages, false)), "");
    assert.strictEqual(enterPlanModeAsked(translated(withCount, false)), '{"count":3}');
  });
});

const permissionAsked = (ask: Omit<ToolAsk, "toolUseID" | "standingRuleAllowed">) => {
  const translation = new Translation("a-message", false, [], () => 0);
  const { request } = translation.requestOpened({
    ...ask,
    toolUseID: "a-tool-call",
    standingRuleAllowed: true,
  });
  const closed = translation.requestClosed("a-tool-call", new Allow({}));
  const answered = closed?.content._tag === "HarnessRequest" ? closed.content.request : undefined;
  return {
    opened: request._tag === "Permission" ? request : undefined,
    answered: answered?._tag === "Permission" ? answered : undefined,
  };
};

const tags = (reports: ReadonlyArray<HarnessReport>) => reports.map((report) => report._tag);

describe("the Turns along a held stream in the translation of Claude Code's messages", () => {
  const recorded = delivered("background-command-finished");
  const firstResult = recorded.findIndex((message) => message.type === "result");
  const secondInit = recorded.findIndex(
    (message, index) =>
      index > firstResult && message.type === "system" && message.subtype === "init",
  );
  const taskEnd = recorded.findIndex(
    (message) => message.type === "system" && message.subtype === "task_updated",
  );

  it("starts a Turn of Claude Code's own after the end of a stopped Turn whose message sent into it Claude Code never took", () => {
    const translation = new Translation("a-message", false, [], () => 0);
    const read = (messages: ReadonlyArray<SDKMessage>) =>
      messages.flatMap((message) => translation.read(message));
    read(recorded.slice(0, firstResult));
    translation.handedIn("never-taken");
    translation.stopped();
    const stoppedEnd = read([recorded[firstResult]!]);
    const [, secondMessage = ""] = readRecording("background-command-finished").flatMap((entry) =>
      "in" in entry ? [entry.in.uuid ?? ""] : [],
    );
    translation.turnHandedIn(secondMessage);
    const next = read(recorded.slice(secondInit, taskEnd));
    const own = read(recorded.slice(taskEnd));

    assert.strictEqual(
      turnEnd(stoppedEnd)?._tag === "TurnEnded" && turnEnd(stoppedEnd)?.reason,
      "interrupted",
    );
    assert.include(tags(next), "TurnEnded");
    assert.include(tags(own), "TurnStarted");
    assert.include(tags(own), "TurnEnded");
  });

  it("names no opener for a Turn of Claude Code's own when no task ended since the Turn before began", () => {
    const translation = new Translation("a-message", false, [], () => 0);
    const read = (messages: ReadonlyArray<SDKMessage>) =>
      messages.flatMap((message) => translation.read(message));
    read(recorded.slice(0, taskEnd));
    const own = read(recorded.slice(taskEnd));
    const later = read(recorded.slice(secondInit, secondInit + 1));

    const started = own.find((report) => report._tag === "TurnStarted");
    assert.isNotNull(started?._tag === "TurnStarted" ? started.task : null);
    const startedLater = later.find((report) => report._tag === "TurnStarted");
    assert.isNull(startedLater?._tag === "TurnStarted" ? startedLater.task : undefined);
  });
});

describe("the detail of a permission Claude Code asks for", () => {
  it("holds a file write's change to the file, also once the user answered, and no detail", () => {
    const { answered, opened } = permissionAsked({
      tool: "Write",
      input: { file_path: "/scratch/work/notes.txt", content: "first line\nsecond line\n" },
    });

    const change = new FileChange({
      path: "/scratch/work/notes.txt",
      hunks: [
        new ChangeHunk({
          oldStart: 0,
          newStart: 1,
          lines: [
            new ChangedLine({ sign: "+", text: "first line" }),
            new ChangedLine({ sign: "+", text: "second line" }),
          ],
        }),
      ],
      added: 2,
      removed: 0,
      cut: false,
      everyOccurrence: false,
    });
    assert.strictEqual(opened?.asked, "/scratch/work/notes.txt");
    assert.isNull(opened?.detail);
    assert.deepStrictEqual(opened?.change, change);
    assert.deepStrictEqual(answered?.change, change);
    assert.deepStrictEqual(answered?.answer, new Allow({}));
  });

  it("holds a notebook edit's new cell source, and nothing for a cell deleted", () => {
    const edited = permissionAsked({
      tool: "NotebookEdit",
      input: { notebook_path: "/scratch/work/a.ipynb", new_source: "print(1)" },
    });
    const deleted = permissionAsked({
      tool: "NotebookEdit",
      input: { notebook_path: "/scratch/work/a.ipynb", new_source: "", edit_mode: "delete" },
    });

    assert.strictEqual(edited.opened?.detail, "print(1)");
    assert.strictEqual(edited.opened?.asked, "/scratch/work/a.ipynb");
    assert.isNull(deleted.opened?.detail);
  });

  it("holds a command in full", () => {
    const command = "git status && git diff --stat";

    const { opened } = permissionAsked({
      tool: "Bash",
      input: { command, description: "Show the changes" },
    });

    assert.strictEqual(opened?.asked, command);
    assert.strictEqual(opened?.detail, command);
  });

  it("holds nothing for a tool it shows nothing more of, and for an input of another shape", () => {
    const unknown = permissionAsked({ tool: "WebFetch", input: { url: "https://example.com" } });
    const misshapen = permissionAsked({ tool: "Write", input: { file_path: "/a", content: 1 } });

    assert.isNull(unknown.opened?.detail);
    assert.isNull(unknown.opened?.change);
    assert.isNull(misshapen.opened?.detail);
    assert.isNull(misshapen.opened?.change);
  });

  it("cuts a huge detail at its limit with a mark, never inside a character of two code units", () => {
    // An emoji takes two code units; one would straddle the cut.
    const command = `${"a".repeat(detailLimit - 3)}${"😀".repeat(5000)}`;

    const { opened } = permissionAsked({ tool: "Bash", input: { command } });

    const detail = opened?.detail ?? "";
    assert.isAtMost(detail.length, detailLimit);
    assert.isTrue(detail.endsWith("a\n…"));
    assert.isTrue(command.startsWith(detail.slice(0, -2)));
    assert.isTrue(detail.isWellFormed());
  });
});

const todoListsIn = (reports: ReadonlyArray<HarnessReport>) =>
  reports.flatMap((report) =>
    report._tag === "ItemReported" && report.content._tag === "TodoList"
      ? [report.content.todos.map((todo) => `${todo.id} ${todo.text} ${todo.status}`)]
      : [],
  );

const todoToolCallsIn = (reports: ReadonlyArray<HarnessReport>) =>
  [...toolCallsIn(reports).keys()].filter((tool) => tool.startsWith("Task") && tool !== "TaskStop");

const translatedWithTodos = (
  messages: ReadonlyArray<SDKMessage>,
  resumed: boolean,
  todoList: ReadonlyArray<Todo>,
) => {
  const translation = new Translation("a-message", resumed, todoList, () => 0);
  return messages.flatMap((message) => translation.read(message));
};

const resultOf = (messages: ReadonlyArray<SDKMessage>, toolUseId: string) =>
  messages.find(
    (message) =>
      message.type === "user" &&
      typeof message.message.content !== "string" &&
      message.message.content.some(
        (block) => block.type === "tool_result" && block.tool_use_id === toolUseId,
      ),
  );

const callsOf = (messages: ReadonlyArray<SDKMessage>, tool: string) =>
  messages.flatMap((message) =>
    message.type === "assistant"
      ? message.message.content.flatMap((block) =>
          block.type === "tool_use" && block.name === tool ? [block.id] : [],
        )
      : [],
  );

const rewritten = (message: SDKMessage, text: string, by: string): SDKMessage => {
  const parsed: unknown = JSON.parse(JSON.stringify(message).replaceAll(text, by));
  return isMessage(parsed) ? parsed : assert.fail("The rewritten message is no message.");
};

const handed = [
  new Todo({ id: "task 1", text: "Write a.txt", status: "done" }),
  new Todo({ id: "task 2", text: "Write b.txt", status: "inProgress" }),
  new Todo({ id: "task 3", text: "Write c.txt", status: "open" }),
];

describe("the translation of Claude Code's todo list", () => {
  it("reads what TaskUpdate did from its result, so that a call whose input names the todo under a key Claude Code repairs still updates and deletes it", () => {
    // Claude Code maps `id` to `taskId` before it runs the call, and streams the input as the
    // Model wrote it (https://code.claude.com/docs/en/agent-sdk/todo-tracking).
    const messages = queryOf("todo-list-tasks", "last").map((message) =>
      message.type === "assistant" ? rewritten(message, '"taskId":', '"id":') : message,
    );

    const reports = translatedWithTodos(messages, true, handed);

    assert.deepStrictEqual(todoListsIn(reports), [
      ["task 1 Write a.txt done", "task 2 Write b.txt inProgress"],
      ["task 1 Write a.txt done", "task 2 Write b.txt done"],
    ]);
    assert.deepStrictEqual(todoToolCallsIn(reports), []);
  });

  it("starts from the list it was handed, and from no list once the Turn goes on in a new conversation, as Claude Code keeps the list with its conversation", () => {
    const messages = queryOf("todo-list-tasks", "first");
    const kept = new Translation("a-message", true, [handed[2] ?? handed[0]!], () => 0);
    const afresh = new Translation("a-message", true, handed, () => 0);
    afresh.startsAfresh();

    const fromKept = todoListsIn(messages.flatMap((message) => kept.read(message)));
    const fromNone = todoListsIn(messages.flatMap((message) => afresh.read(message)));

    assert.deepStrictEqual(fromKept[0], ["task 3 Write c.txt open", "task 1 Write a.txt open"]);
    assert.deepStrictEqual(fromNone[0], ["task 1 Write a.txt open"]);
  });

  it("keeps the list TodoWrite wrote apart from the one of the tools that change one todo, so that a Turn whose Claude Code uses the other starts that one", () => {
    const written = [
      new Todo({ id: "place 0", text: "Written first", status: "done" }),
      new Todo({ id: "place 1", text: "Written second", status: "open" }),
    ];

    const reports = translatedWithTodos(queryOf("todo-list-tasks", "first"), true, written);

    assert.deepStrictEqual(todoListsIn(reports)[0], ["task 1 Write a.txt open"]);
  });

  it("changes nothing for a todo tool call that failed or whose result comes twice, and reports no tool call for either", () => {
    const messages = queryOf("todo-list-tasks", "first");
    const [firstCreate = ""] = callsOf(messages, "TaskCreate");
    const [toInProgress = ""] = callsOf(messages, "TaskUpdate");
    const again = resultOf(messages, toInProgress);
    const failedCreate = resultOf(messages, firstCreate);
    const withFailedCreate = messages.map((message) =>
      message === failedCreate
        ? rewritten(message, '"type":"tool_result"', '"type":"tool_result","is_error":true')
        : message,
    );
    const resultAt = withFailedCreate.findIndex((message) => message.type === "result");

    const reports = translatedWithTodos(
      [
        ...withFailedCreate.slice(0, resultAt),
        ...(again === undefined ? [] : [again]),
        ...withFailedCreate.slice(resultAt),
      ],
      false,
      [],
    );

    assert.deepStrictEqual(todoListsIn(reports), [
      ["task 2 Write b.txt open"],
      ["task 2 Write b.txt open", "task 3 Write c.txt open"],
      ["task 2 Write b.txt inProgress", "task 3 Write c.txt open"],
    ]);
    assert.deepStrictEqual(todoToolCallsIn(reports), []);
  });
});

describe("a task Claude Code reports started after its tool call's result", () => {
  it("is reported as a Background Task of that tool call, and resolves to its stop ID", () => {
    const inOrder = queryOf("background-command-finished", "first");
    const start = inOrder.find(
      (message) => message.type === "system" && message.subtype === "task_started",
    );
    if (start?.type !== "system" || start.subtype !== "task_started") {
      return assert.fail("The recording holds no start of a task.");
    }
    const late = inOrder
      .filter((message) => message !== start)
      .flatMap((message) => (holdsToolResult(message) ? [message, start] : [message]));
    const translation = new Translation("a-message", false, [], () => 0);

    const reports = late.flatMap((message) => translation.read(message));

    const call = toolCallsIn(reports).get("Bash");
    const tasks = reports.flatMap((report) =>
      report._tag === "ItemReported" && report.content._tag === "BackgroundTask"
        ? [{ id: report.id, closing: report.closing, task: report.content }]
        : [],
    );
    const [reported] = tasks;
    if (reported === undefined || call?._tag !== "ItemReported") {
      return assert.fail("No Background Task was reported.");
    }
    assert.strictEqual(call.closing, "completed");
    assert.strictEqual(reported.closing, null);
    assert.strictEqual(reported.task.kind, "command");
    assert.strictEqual(reported.task.toolCall, call.id);
    assert.strictEqual(
      reported.task.asked,
      call.content._tag === "ToolCall" ? call.content.asked : undefined,
    );
    assert.strictEqual(translation.tasks.taskIdOf(reported.id), start.task_id);
  });
});

const heapInMegabytes = (): number => {
  setFlagsFromString("--expose-gc");
  runInNewContext("gc()");
  return process.memoryUsage().heapUsed / 1024 / 1024;
};

/**
 * The messages of the Turn of `message`, whose 10 tool calls, of a tool that starts no task and of
 * one that can in turn, are each asked and answered `text`.
 */
const turnOfToolCalls = (message: string, text: () => string): ReadonlyArray<SDKMessage> => {
  const messages = queryOf("tool-calls", "first");
  const init = messages.find((message) => message.type === "system" && message.subtype === "init");
  const answer = messages.find((message) => message.type === "assistant");
  const resultOfCall = messages.filter((message) => message.type === "user").find(holdsToolResult);
  const result = messages.find((message) => message.type === "result");
  if (
    init === undefined ||
    answer === undefined ||
    resultOfCall === undefined ||
    result === undefined
  ) {
    return assert.fail("The recording holds no Turn with a tool call.");
  }
  const steps = Array.from({ length: 10 }, (_, step): ReadonlyArray<SDKMessage> => {
    const id = `toolu_${randomUUID()}`;
    const asked =
      step % 2 === 0
        ? { name: "Write", input: { content: text() } }
        : { name: "Bash", input: { command: text() } };
    const call = { type: "tool_use" as const, id, ...asked };
    return [
      { ...answer, message: { ...answer.message, id: `msg_${randomUUID()}`, content: [call] } },
      {
        ...resultOfCall,
        message: {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: id, content: text() }],
        },
      },
    ];
  });
  return [init, ...steps.flat(), { ...result, user_message_uuids: [message] }];
};

describe("the memory of a Translation, which lasts as long as its Claude Code", () => {
  it("does not hold what the completed tool calls of many Turns were asked and answered", () => {
    let written = 0;
    const text = () => {
      written += 1;
      return Buffer.alloc(40_000, `line ${written} `).toString("latin1");
    };
    const translation = new Translation("a-message", false, [], () => 0);
    const play = (id: string): number =>
      turnOfToolCalls(id, text)
        .flatMap((message) => translation.read(message))
        .filter((report) => report._tag === "ItemReported" && report.closing !== null).length;
    const closedInTheFirst = play("a-message");
    const afterOne = heapInMegabytes();
    for (let turn = 0; turn < 40; turn += 1) {
      const id = randomUUID();
      translation.turnHandedIn(id);
      play(id);
    }

    const grownBy = heapInMegabytes() - afterOne;

    assert.strictEqual(closedInTheFirst, 10);
    assert.isTrue(translation.idle);
    assert.isBelow(grownBy, 4);
  });
});
