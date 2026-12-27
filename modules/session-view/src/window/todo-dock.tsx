import { text } from "@dm-bench/core/texts";
import type { Todo } from "@dm-bench/core/shapes";
import { cn } from "@dm-bench/ui/class-names";
import { ChevronRightIcon, ListTodoIcon } from "@dm-bench/ui/icons";

import { TodoLines, TodoMark } from "./todo-lines.tsx";

const inProgressOrElseFirstOpen = (todos: ReadonlyArray<Todo>): Todo | undefined =>
  todos.find((todo) => todo.status === "inProgress") ??
  todos.find((todo) => todo.status === "open");

/**
 * The Session's todo list, docked above the message box while a todo of it is not done.
 * Folded, as it is at first, it shows the current todo with its mark and how many are done;
 * opened, every todo, scrolling when long. `active` tells whether a Turn runs in the Session.
 */
export const TodoDock = ({
  todos,
  active,
  open,
  onOpen,
}: {
  readonly todos: ReadonlyArray<Todo>;
  readonly active: boolean;
  readonly open: boolean;
  readonly onOpen: (open: boolean) => void;
}) => {
  const current = inProgressOrElseFirstOpen(todos);
  if (current === undefined) {
    return null;
  }
  const done = todos.filter((todo) => todo.status === "done").length;
  return (
    <section
      aria-label={text("session.todoList")}
      data-todo-dock={open ? "open" : "folded"}
      className="mx-3 rounded-t-xl border border-b-0 bg-panel max-md:mx-2"
    >
      <button
        type="button"
        aria-expanded={open}
        onClick={() => onOpen(!open)}
        className="flex min-h-10 w-full items-center gap-2.5 px-3.5 text-left text-[13px]"
      >
        {open ? (
          <ListTodoIcon aria-hidden className="size-3.5 shrink-0" />
        ) : (
          <TodoMark status={current.status} active={active} />
        )}
        <span className="min-w-0 flex-1 truncate">
          {open ? text("session.todoList") : current.text}
        </span>
        <span className="shrink-0 text-muted-foreground tabular-nums">
          {text("session.todoList.done", { done: String(done), total: String(todos.length) })}
        </span>
        <ChevronRightIcon
          aria-hidden
          className={cn(
            "size-3.5 shrink-0 opacity-60 transition-transform duration-150",
            open ? "rotate-90" : "-rotate-90",
          )}
        />
      </button>
      {open ? (
        <TodoLines
          todos={todos}
          active={active}
          className="max-h-[32dvh] overflow-y-auto px-3.5 pb-3 text-[13px]"
        />
      ) : null}
    </section>
  );
};
