import { text } from "@dm-bench/core/texts";
import type { SessionItemId } from "@dm-bench/core/shapes";
import { Button } from "@dm-bench/ui/button";
import { cn } from "@dm-bench/ui/class-names";
import { ChevronRightIcon } from "@dm-bench/ui/icons";
import { Spinner } from "@dm-bench/ui/spinner";
import { DateTime } from "effect";

import type { OpenTask } from "../client.ts";
import { duration } from "./duration.ts";
import { useNowEachSecond } from "./now.tsx";
import { KindIcon, kindText } from "./task-kind.tsx";

const TaskLine = ({
  shown,
  now,
  stopping,
  onStop,
}: {
  readonly shown: OpenTask;
  readonly now: number;
  readonly stopping: boolean;
  readonly onStop: (task: SessionItemId) => void;
}) => {
  const { item, task } = shown;
  return (
    <li
      data-background-task={stopping ? "stopping" : "running"}
      className="flex min-h-9 items-center gap-2.5 px-3.5 text-[13px]"
    >
      <KindIcon kind={task.kind} className="size-3.5" />
      <span className="min-w-0 flex-1 truncate">{task.title}</span>
      <span className="shrink-0 text-muted-foreground max-md:hidden">
        {text(kindText(task.kind))}
      </span>
      {task.startedAt === null ? null : (
        <span className="shrink-0 text-muted-foreground tabular-nums">
          {duration(now - DateTime.toEpochMillis(task.startedAt))}
        </span>
      )}
      {stopping ? (
        <span className="flex h-6 shrink-0 items-center gap-1.5 px-2 text-xs text-muted-foreground">
          <Spinner className="size-3" />
          {text("session.backgroundTasks.stopping")}
        </span>
      ) : (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="text-muted-foreground"
          aria-label={text("session.backgroundTasks.stopTask", { task: task.title })}
          onClick={() => onStop(item.id)}
        >
          {text("session.backgroundTasks.stop")}
        </Button>
      )}
    </li>
  );
};

/**
 * The Session's open Background Tasks, docked above the message box while one is open, above the
 * todo list's line. Folded, as it is at first, it shows a spinner and the one task's title, or
 * how many run; opened, a row for each task with its kind, its title, how long it has run and
 * Stop, and Stop all in its head. A task whose stop was asked (`stopping`) reads "Stopping…"
 * until the Harness reports its end, which closes it and takes it off the list.
 */
export const BackgroundDock = ({
  tasks,
  stopping,
  open,
  onOpen,
  onStop,
  onStopAll,
}: {
  readonly tasks: ReadonlyArray<OpenTask>;
  readonly stopping: ReadonlySet<SessionItemId>;
  readonly open: boolean;
  readonly onOpen: (open: boolean) => void;
  readonly onStop: (task: SessionItemId) => void;
  readonly onStopAll: () => void;
}) => {
  const now = useNowEachSecond();
  const [only, ...others] = tasks;
  if (only === undefined) {
    return null;
  }
  const line =
    others.length === 0
      ? only.task.title
      : text("session.backgroundTasks.running", { count: String(tasks.length) });
  const head = open ? text("session.backgroundTasks") : line;
  return (
    <section
      aria-label={text("session.backgroundTasks")}
      data-background-dock={open ? "open" : "folded"}
      className="mx-3 rounded-t-xl border border-b-0 bg-panel max-md:mx-2"
    >
      <div className="relative flex min-h-10 items-center gap-2.5 px-3.5 text-[13px]">
        <button
          type="button"
          aria-expanded={open}
          aria-label={head}
          onClick={() => onOpen(!open)}
          className="absolute inset-0 rounded-t-xl outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        />
        <Spinner className="size-3.5" />
        <span className="min-w-0 flex-1 truncate">{head}</span>
        {open ? (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="relative text-muted-foreground"
            disabled={tasks.every(({ item }) => stopping.has(item.id))}
            onClick={onStopAll}
          >
            {text("session.backgroundTasks.stopAll")}
          </Button>
        ) : null}
        <ChevronRightIcon
          aria-hidden
          className={cn(
            "size-3.5 shrink-0 opacity-60 transition-transform duration-150",
            open ? "rotate-90" : "-rotate-90",
          )}
        />
      </div>
      {open ? (
        <ul className="max-h-[32dvh] overflow-y-auto pb-1.5">
          {tasks.map((task) => (
            <TaskLine
              key={task.item.id}
              shown={task}
              now={now}
              stopping={stopping.has(task.item.id)}
              onStop={onStop}
            />
          ))}
        </ul>
      ) : null}
    </section>
  );
};
