import { text } from "@dm-bench/core/texts";
import type { ReactNode } from "react";
import type { BackgroundTask, SessionItem } from "@dm-bench/core/shapes";
import { ErrorBoundary } from "@dm-bench/ui/error-boundary";
import { Spinner } from "@dm-bench/ui/spinner";
import {
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
} from "@dm-bench/ui/trace";

import { AnswerText } from "./answer-text.tsx";
import { duration } from "./duration.ts";
import { itemData } from "./item-data.ts";
import { KindIcon, kindText } from "./task-kind.tsx";
import { useTaskRowOpen } from "./task-rows-open.tsx";

const StateMark = ({ closing }: { readonly closing: SessionItem["closing"] }) => {
  switch (closing) {
    case null:
      return (
        <>
          <Spinner className="size-3" />
          <span className="sr-only">{text("session.task.running")}</span>
        </>
      );
    case "completed":
      return null;
    case "failed":
      return <span className="shrink-0 text-xs text-removed">{text("session.task.failed")}</span>;
    case "interrupted":
      return (
        <span className="shrink-0 text-xs text-muted-foreground">
          {text("session.task.stopped")}
        </span>
      );
    case "cancelled":
      return (
        <span className="shrink-0 text-xs text-muted-foreground">
          {text("session.task.cutOff")}
        </span>
      );
  }
};

const secondLine = (item: SessionItem, task: BackgroundTask): string => {
  const kind = text(kindText(task.kind));
  if (item.closing === null) {
    return task.activity === null
      ? kind
      : text("session.task.doing", { kind, activity: task.activity });
  }
  return task.ranForMillis === null
    ? kind
    : text("session.task.ranFor", { kind, duration: duration(task.ranForMillis) });
};

const Output = ({ children }: { readonly children: string }) => (
  <pre className="max-h-64 overflow-auto rounded-md bg-foreground/[0.04] px-3 py-2 font-mono text-xs leading-5 whitespace-pre-wrap wrap-anywhere text-muted-foreground">
    {children}
  </pre>
);

const EndLine = ({ task }: { readonly task: BackgroundTask }) => {
  if (task.endLine === null) {
    return null;
  }
  return task.kind === "subagent" ? (
    <AnswerText text={task.endLine} arriving={false} dense className="border-t pt-3" />
  ) : (
    <Output>{task.endLine}</Output>
  );
};

/**
 * A Background Task's row, in the place of the tool call that started it, as Variant A draws a
 * subagent's card: its kind's icon, its title, what kind of work it is and what it does now or,
 * once it ended, how long it ran, and how it stands. Opened, it shows what it was asked, a
 * subagent's own rows (`children`), and the Harness's line at its end, a subagent's report in
 * Markdown; it stays opened when its Turn ends.
 */
export const TaskRow = ({
  item,
  task,
  children,
}: {
  readonly item: SessionItem;
  readonly task: BackgroundTask;
  readonly children?: ReactNode;
}) => {
  const [open, setOpen] = useTaskRowOpen(item.id);
  return (
    <TraceCollapsible
      {...itemData(item)}
      open={open}
      onOpenChange={setOpen}
      data-state={item.closing ?? "running"}
      className="my-1.5 overflow-hidden rounded-xl border"
    >
      <TraceCollapsibleTrigger
        quietChevron
        className="flex min-h-12 w-full max-w-none gap-3 rounded-none px-3.5 py-2 text-foreground hover:bg-muted/40 hover:text-foreground"
      >
        <KindIcon kind={task.kind} className="size-4" />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm">{task.title}</span>
          <span className="block truncate text-xs text-muted-foreground">
            {secondLine(item, task)}
          </span>
        </span>
        <StateMark closing={item.closing} />
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent className="m-0 gap-3 border-t border-l-0 px-3.5 py-3">
        <ErrorBoundary
          surface="taskCard"
          message={text("fault.taskCard")}
          detail={text("fault.goesOn")}
          retry={text("fault.retry")}
        >
          <Output>{task.asked}</Output>
          {children}
          <EndLine task={task} />
        </ErrorBoundary>
      </TraceCollapsibleContent>
    </TraceCollapsible>
  );
};
