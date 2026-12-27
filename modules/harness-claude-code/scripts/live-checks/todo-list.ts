import type { SessionItem } from "@dm-bench/core/shapes";
import { Effect, Stream } from "effect";

import type { AgentSdk } from "../../src/host.ts";
import { carriesTodoList } from "../../src/translation/todo-list.ts";
import { liveJourney } from "../journey.ts";
import { heldOf } from "../journey-steps.ts";
import type { JourneyResult } from "../journey-types.ts";
import { completedTurn, processChecks } from "./check.ts";
import type { Check } from "./check.ts";

const todoToolsSwitch = "CLAUDE_CODE_ENABLE_TODO_TOOLS";
// With it set to 0, Claude Code gives TodoWrite in place of the tools the task names (#63).
const oneTodoToolsSwitch = "CLAUDE_CODE_ENABLE_TASKS";
// It has Claude Code keep the list of those tools under its name, shared by every conversation
// (https://code.claude.com/docs/en/env-vars).
const sharedTaskList = "CLAUDE_CODE_TASK_LIST_ID";

const todoListTask =
  "Keep a todo list with the TaskCreate and TaskUpdate tools. Create two todos, one TaskCreate call each, with the subjects Write a.txt and Write b.txt. Then work through them in order: mark one in progress, create its file with its letter as its text using the Write tool, and mark it completed. When both are completed, reply with the single word done.";

export interface TodoJourneyResult extends JourneyResult {
  /** Whether the Host's own environment set Claude Code's switch for its todo tools. */
  readonly switched: boolean;
  /** The tools Claude Code listed in its first message of each query, in their order. */
  readonly toolsListed: ReadonlyArray<ReadonlyArray<string>>;
}

const withToolsListed = (sdk: AgentSdk, listed: Array<ReadonlyArray<string>>): AgentSdk => ({
  ...sdk,
  query: (params) =>
    Effect.map(sdk.query(params), (running) => ({
      ...running,
      messages: running.messages.pipe(
        Stream.tap((message) =>
          Effect.sync(() => {
            if (message.type === "system" && message.subtype === "init") {
              listed.push(message.tools);
            }
          }),
        ),
      ),
    })),
});

const environmentFor = (switched: boolean): Readonly<Record<string, string | undefined>> =>
  switched
    ? { [todoToolsSwitch]: "1", [oneTodoToolsSwitch]: undefined, [sharedTaskList]: undefined }
    : { [todoToolsSwitch]: undefined };

const setEnvironment = (values: Readonly<Record<string, string | undefined>>) => {
  for (const [name, value] of Object.entries(values)) {
    if (value === undefined) {
      delete process.env[name];
    } else {
      process.env[name] = value;
    }
  }
};

/**
 * The task under Full access, with the Host's own environment setting Claude Code's switch for
 * its todo tools when `switched`, and without it otherwise; the Host's environment is as it
 * was afterwards. It runs on real time and spends the user's usage.
 */
export const liveTodoJourney = Effect.fn("liveTodoJourney")(function* (
  sdk: AgentSdk,
  switched: boolean,
) {
  const listed: Array<ReadonlyArray<string>> = [];
  yield* Effect.acquireRelease(
    Effect.sync(() => {
      const set = environmentFor(switched);
      const before = Object.fromEntries(Object.keys(set).map((name) => [name, process.env[name]]));
      setEnvironment(set);
      return before;
    }),
    (before) => Effect.sync(() => setEnvironment(before)),
  );
  const result = yield* liveJourney(withToolsListed(sdk, listed), [todoListTask], {
    permissionMode: "fullAccess",
  });
  return { ...result, switched, toolsListed: listed } satisfies TodoJourneyResult;
});

/** Claude Code's ids of the conversations the runs' Turns ran on. */
export const conversationsOf = (results: ReadonlyArray<JourneyResult>): ReadonlySet<string> =>
  new Set(
    results.flatMap((result) =>
      [...heldOf(result.updates).turns.values()].flatMap(
        (turn) => turn.conversation.conversationId ?? [],
      ),
    ),
  );

const todoListsOf = (items: ReadonlyArray<SessionItem>) =>
  items.flatMap((item) => (item.content._tag === "TodoList" ? [item.content.todos] : []));

export const todoListChecks = (result: TodoJourneyResult): ReadonlyArray<Check> => {
  const items = [...heldOf(result.updates).items.values()];
  const lists = todoListsOf(items);
  const todoToolsListed = result.toolsListed.flat().filter(carriesTodoList);
  const todoCallsSaved = items.filter(
    (item) => item.content._tag === "ToolCall" && carriesTodoList(item.content.tool),
  );
  if (!result.switched) {
    return [
      completedTurn(result),
      [
        "with the Host's environment as it is, Claude Code lists no todo tool: DM Bench switched none on",
        result.toolsListed.length > 0 && todoToolsListed.length === 0,
      ],
      ["no todo list was saved", lists.length === 0],
      ...processChecks(result),
    ];
  }
  const last = lists.at(-1) ?? [];
  return [
    completedTurn(result),
    [
      "with the Host's environment switching them on, Claude Code lists its todo tools",
      todoToolsListed.includes("TaskCreate") && todoToolsListed.includes("TaskUpdate"),
    ],
    [
      "each change of the list was saved as one todo list of the main agent, whole, each unlike the one before",
      lists.length >= 3 &&
        lists.every(
          (list, place) => place === 0 || JSON.stringify(list) !== JSON.stringify(lists[place - 1]),
        ) &&
        items.every((item) => item.content._tag !== "TodoList" || item.subagent === null),
    ],
    [
      "the last list holds both todos, Write a.txt and Write b.txt, done",
      last.map((todo) => `${todo.text} ${todo.status}`).join(", ") ===
        "Write a.txt done, Write b.txt done",
    ],
    ["no todo tool call was saved as a tool call", todoCallsSaved.length === 0],
    ...processChecks(result),
  ];
};
