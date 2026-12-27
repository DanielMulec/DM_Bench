import { text } from "@dm-bench/core/texts";
import type { Todo, TodoStatus } from "@dm-bench/core/shapes";
import { cn } from "@dm-bench/ui/class-names";
import { CheckIcon, CircleDashedIcon, CircleDotIcon } from "@dm-bench/ui/icons";
import { Spinner } from "@dm-bench/ui/spinner";

const statusTexts = {
  open: "session.todo.open",
  inProgress: "session.todo.inProgress",
  done: "session.todo.done",
} as const;

/**
 * How a todo stands: a check once done, a dashed circle while open, and while in progress a
 * spinner when a Turn runs (`active`) or a dot when none does.
 */
export const TodoMark = ({
  status,
  active,
}: {
  readonly status: TodoStatus;
  readonly active: boolean;
}) => (
  <>
    {status === "done" ? (
      <CheckIcon aria-hidden className="size-3.5 shrink-0 text-added" />
    ) : status === "inProgress" ? (
      active ? (
        <Spinner className="size-3.5 motion-reduce:animate-none" />
      ) : (
        <CircleDotIcon aria-hidden className="size-3.5 shrink-0 text-working" />
      )
    ) : (
      <CircleDashedIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground/60" />
    )}
    <span className="sr-only">{text(statusTexts[status])}</span>
  </>
);

/** Every todo of a list with its mark, done and open ones muted. */
export const TodoLines = ({
  todos,
  active,
  className,
}: {
  readonly todos: ReadonlyArray<Todo>;
  readonly active: boolean;
  readonly className?: string;
}) => (
  <ul className={cn("flex flex-col gap-1.5 text-sm", className)}>
    {todos.map((todo) => (
      <li key={todo.id} data-todo-status={todo.status} className="flex items-start gap-2.5">
        <span className="mt-[3px] flex">
          <TodoMark status={todo.status} active={active} />
        </span>
        <span className={cn("min-w-0", todo.status !== "inProgress" && "text-muted-foreground")}>
          {todo.text}
        </span>
      </li>
    ))}
  </ul>
);
