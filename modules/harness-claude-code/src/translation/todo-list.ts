import { Todo } from "@dm-bench/core/shapes";
import type { TodoStatus } from "@dm-bench/core/shapes";
import { Option, Schema } from "effect";

/*
 * Claude Code keeps its todo list in one of two encodings, by `CLAUDE_CODE_ENABLE_TASKS`
 * (#63): the tools that create and update one todo, whose ids come in their results, and
 * `TodoWrite`, which writes the whole list in each call. Claude Code repairs some keys of a
 * call's input before it runs it without showing the repair in the stream, so what a call did
 * is read from its structured result, where it gives one
 * (https://code.claude.com/docs/en/agent-sdk/todo-tracking). The shapes are the Agent SDK's
 * `sdk-tools.d.ts` 0.3.357: `TaskCreateOutput`, `TaskUpdateOutput` and `TodoWriteOutput`.
 */

const ClaudeStatus = Schema.Literals(["pending", "in_progress", "completed"]);
type ClaudeStatus = typeof ClaudeStatus.Type;

const statusOf = (status: ClaudeStatus): TodoStatus => {
  switch (status) {
    case "pending":
      return "open";
    case "in_progress":
      return "inProgress";
    case "completed":
      return "done";
  }
};

const WrittenTodos = Schema.Array(Schema.Struct({ content: Schema.String, status: ClaudeStatus }));
const decodeWriteOutput = Schema.decodeUnknownOption(Schema.Struct({ newTodos: WrittenTodos }));
const decodeCreated = Schema.decodeUnknownOption(
  Schema.Struct({ task: Schema.Struct({ id: Schema.String, subject: Schema.String }) }),
);
const decodeUpdated = Schema.decodeUnknownOption(
  Schema.Struct({
    success: Schema.Literal(true),
    taskId: Schema.String,
    updatedFields: Schema.Array(Schema.String),
    statusChange: Schema.optionalKey(
      Schema.Struct({
        from: Schema.String,
        to: Schema.Literals(["pending", "in_progress", "completed", "deleted"]),
      }),
    ),
  }),
);
const decodeSubject = Schema.decodeUnknownOption(Schema.Struct({ subject: Schema.String }));

type Todos = ReadonlyArray<Todo>;

const writtenId = (place: number): string => `place ${place}`;
const taskId = (id: string): string => `task ${id}`;
const keptByTheTaskToolsOnly = (list: Todos): Todos =>
  list.filter((kept) => kept.id.startsWith("task "));

/** How a todo tool's call changes the list, from its input and its structured result. */
type Change = (list: Todos, input: unknown, output: unknown) => Option.Option<Todos>;

const written: Change = (_list, _input, output) =>
  Option.map(decodeWriteOutput(output), ({ newTodos }) =>
    newTodos.map(
      (each, place) =>
        new Todo({ id: writtenId(place), text: each.content, status: statusOf(each.status) }),
    ),
  );

const created: Change = (list, _input, output) =>
  Option.map(decodeCreated(output), ({ task }) => [
    ...keptByTheTaskToolsOnly(list).filter((kept) => kept.id !== taskId(task.id)),
    new Todo({ id: taskId(task.id), text: task.subject, status: "open" }),
  ]);

const updated: Change = (list, input, output) =>
  Option.map(decodeUpdated(output), (done) => {
    const to = done.statusChange?.to;
    const id = taskId(done.taskId);
    if (to === "deleted") {
      return keptByTheTaskToolsOnly(list).filter((kept) => kept.id !== id);
    }
    const subject = done.updatedFields.includes("subject")
      ? Option.getOrUndefined(Option.map(decodeSubject(input), ({ subject }) => subject))
      : undefined;
    return keptByTheTaskToolsOnly(list).map((kept) =>
      kept.id === id
        ? new Todo({
            id: kept.id,
            text: subject ?? kept.text,
            status: to === undefined ? kept.status : statusOf(to),
          })
        : kept,
    );
  });

const changesByTool: ReadonlyMap<string, Change> = new Map([
  ["TodoWrite", written],
  ["TaskCreate", created],
  ["TaskUpdate", updated],
]);

/** Whether the tool is one of those that change Claude Code's todo list. */
export const carriesTodoList = (tool: string): boolean => changesByTool.has(tool);

const sameTodos = (a: Todos, b: Todos): boolean =>
  a.length === b.length &&
  a.every(
    (each, place) =>
      each.id === b[place]?.id && each.text === b[place].text && each.status === b[place].status,
  );

/**
 * The todo list of Claude Code's main agent as its todo tools change it. It starts from the
 * list the Turn was handed, so that a change of one todo gives the whole list.
 */
export class TodoTracking {
  #list: Todos;
  readonly #calls = new Map<
    string,
    { readonly change: Change; readonly input: unknown; resulted: boolean }
  >();

  constructor(handed: Todos) {
    this.#list = handed;
  }

  /** Starts from an empty list, as a new Harness Conversation of Claude Code's does. */
  startsAfresh(): void {
    this.#list = [];
  }

  /**
   * Notes a tool call of the main agent, `toolUseId`; whether it changes the todo list, so that
   * it is reported as the todo list and not as a tool call.
   */
  called(toolUseId: string, tool: string, input: unknown): boolean {
    const change = changesByTool.get(tool);
    if (change === undefined) {
      return false;
    }
    if (!this.#calls.has(toolUseId)) {
      this.#calls.set(toolUseId, { change, input, resulted: false });
    }
    return true;
  }

  /** Whether the tool call `toolUseId` was noted as one that changes the todo list. */
  carries(toolUseId: string): boolean {
    return this.#calls.has(toolUseId);
  }

  /**
   * The whole list after the result of the todo tool call `toolUseId`, read once: from Claude
   * Code's structured `output` of it, unless it `failed`; undefined when it changed nothing.
   */
  resulted(toolUseId: string, output: unknown, failed: boolean): Todos | undefined {
    const call = this.#calls.get(toolUseId);
    if (call === undefined || call.resulted) {
      return undefined;
    }
    call.resulted = true;
    if (failed) {
      return undefined;
    }
    const next = Option.getOrUndefined(call.change(this.#list, call.input, output));
    if (next === undefined || sameTodos(next, this.#list)) {
      return undefined;
    }
    this.#list = next;
    return next;
  }
}
