import { text } from "@dm-bench/core/texts";
import type { HarnessRequest, SessionItem, ToolCall } from "@dm-bench/core/shapes";
import { cn } from "@dm-bench/ui/class-names";
import {
  BanIcon,
  BotIcon,
  BrainIcon,
  FileTextIcon,
  GlobeIcon,
  HandIcon,
  SearchIcon,
  SquareTerminalIcon,
  WrenchIcon,
} from "@dm-bench/ui/icons";
import { Message, MessageContent } from "@dm-bench/ui/message";
import { Spinner } from "@dm-bench/ui/spinner";
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from "@dm-bench/ui/trace";

import { isAllowedForSession, isDecision } from "../client.ts";
import type { WorkRow } from "../client.ts";
import { AnswerText } from "./answer-text.tsx";
import { CompactionLine } from "./compaction-line.tsx";
import { Bubble, bubbleStateOf } from "./bubble.tsx";
import { MessageImages } from "./message-images.tsx";
import { DecisionView } from "./decision.tsx";
import { itemData } from "./item-data.ts";
import { AnswerUnconfirmedLine } from "./quiet-notices.tsx";
import { TaskRow } from "./task-row.tsx";
import { TodoListRow } from "./todo-list-row.tsx";

/** The text of an answer, or of the work between steps, a subagent's muted. */
export const AnswerTextItem = ({
  item,
  between = false,
}: {
  readonly item: SessionItem;
  /** Whether it stands between the steps of the work, not at the Turn's end. */
  readonly between?: boolean;
}) =>
  item.content._tag === "AnswerText" ? (
    <Message {...itemData(item)} className="py-1.5">
      <MessageContent>
        <AnswerText
          text={item.content.text}
          arriving={item.closing === null}
          dense={item.subagent !== null}
          className={
            item.subagent === null
              ? between
                ? "text-foreground/85"
                : undefined
              : "text-muted-foreground"
          }
        />
      </MessageContent>
    </Message>
  ) : null;

const ThinkingRow = ({
  item,
  thought,
}: {
  readonly item: SessionItem;
  readonly thought: string;
}) => {
  const line = (
    <TraceLine status={item.closing === null ? "running" : undefined}>
      <TraceIcon>
        <BrainIcon />
      </TraceIcon>
      <TraceTitle className="shrink-0">
        {text(item.closing === null ? "session.thinking" : "session.thought")}
      </TraceTitle>
      {thought.length === 0 ? null : (
        <span className="min-w-0 truncate opacity-60 group-aria-expanded/trace-trigger:hidden">
          {thought.slice(0, 160)}
        </span>
      )}
    </TraceLine>
  );
  return thought.length === 0 ? (
    <div {...itemData(item)}>{line}</div>
  ) : (
    <TraceCollapsible {...itemData(item)}>
      <TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
      <TraceCollapsibleContent>
        <AnswerText text={thought} arriving={item.closing === null} dense />
      </TraceCollapsibleContent>
    </TraceCollapsible>
  );
};

type CallState = "running" | "waiting" | "completed" | "failed" | "refused" | "unfinished";

const callState = (
  item: SessionItem,
  call: ToolCall,
  permission: SessionItem | null,
): CallState => {
  if (call.refused) {
    return "refused";
  }
  switch (item.closing) {
    case null:
      return permission?.closing === null ? "waiting" : "running";
    case "completed":
    case "failed":
      return item.closing;
    case "interrupted":
    case "cancelled":
      return "unfinished";
  }
};

const toolIconsByNameWords = [
  [/agent|task/iu, BotIcon],
  [/bash|shell|command|exec|terminal|run/iu, SquareTerminalIcon],
  [/grep|glob|search|find|list/iu, SearchIcon],
  [/web|fetch|url|browse/iu, GlobeIcon],
  [/read|write|edit|file|notebook|patch/iu, FileTextIcon],
] as const;

const ToolIcon = ({
  tool,
  startsSubagent,
}: {
  readonly tool: string;
  readonly startsSubagent: boolean;
}) => {
  const Icon = startsSubagent
    ? BotIcon
    : (toolIconsByNameWords.find(([words]) => words.test(tool))?.[1] ?? WrenchIcon);
  return <Icon />;
};

const CallMark = ({ state }: { readonly state: CallState }) => {
  switch (state) {
    case "completed":
      return null;
    case "running":
      return (
        <TraceDescription>
          <Spinner className="size-3" />
          <span className="sr-only">{text("session.tool.running")}</span>
        </TraceDescription>
      );
    case "waiting":
      return (
        <TraceDescription className="text-waiting-foreground">
          <HandIcon aria-hidden className="size-3.5" />
          {text("session.tool.waiting")}
        </TraceDescription>
      );
    case "failed":
      return (
        <TraceDescription className="text-destructive">
          {text("session.tool.failed")}
        </TraceDescription>
      );
    case "refused":
      return (
        <TraceDescription className="text-waiting-foreground">
          <BanIcon aria-hidden className="size-3" />
          {text("session.tool.refused")}
        </TraceDescription>
      );
    case "unfinished":
      return <TraceDescription>{text("session.tool.unfinished")}</TraceDescription>;
  }
};

const CallLine = ({
  call,
  state,
  startsSubagent,
  allowedForSession = false,
}: {
  readonly call: ToolCall;
  readonly state: CallState;
  readonly startsSubagent: boolean;
  readonly allowedForSession?: boolean;
}) => (
  <TraceLine status={state === "running" ? "running" : state === "failed" ? "error" : undefined}>
    <TraceIcon>
      <ToolIcon tool={call.tool} startsSubagent={startsSubagent} />
    </TraceIcon>
    <span className="shrink-0 font-medium text-foreground/80">{call.tool}</span>
    <TraceTitle className="font-mono text-[13px]">{call.asked}</TraceTitle>
    {allowedForSession ? (
      <TraceDescription className="text-muted-foreground">
        {text("session.tool.allowedForSession")}
      </TraceDescription>
    ) : null}
    <CallMark state={state} />
  </TraceLine>
);

const ToolCallRow = ({
  row,
  call,
  sentInto,
}: {
  readonly row: WorkRow;
  readonly call: ToolCall;
  readonly sentInto: string;
}) => {
  const { item, subagent, permission } = row;
  const state = callState(item, call, permission);
  const startsSubagent = subagent.length > 0;
  const work = startsSubagent ? (
    <SubagentRows task={call.asked} rows={subagent} sentInto={sentInto} />
  ) : null;
  if (state === "refused") {
    return (
      <div {...itemData(item)} data-state={state} className="flex flex-col">
        <CallLine call={call} state={state} startsSubagent={startsSubagent} />
        <p className="pl-6 text-[13px] text-pretty text-waiting-foreground">{call.result}</p>
        {work}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-1.5">
      <TraceCollapsible {...itemData(item)} data-state={state}>
        <TraceCollapsibleTrigger>
          <CallLine
            call={call}
            state={state}
            startsSubagent={startsSubagent}
            allowedForSession={isAllowedForSession(permission)}
          />
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent>
          <pre
            className={cn(
              "max-h-64 overflow-auto rounded-md px-3 py-2 font-mono text-xs leading-5 whitespace-pre-wrap wrap-anywhere",
              state === "failed"
                ? "bg-destructive/[0.06] text-destructive"
                : "bg-foreground/[0.04]",
            )}
          >
            {call.result === null || call.result.length === 0
              ? text("session.tool.noResult")
              : call.result}
          </pre>
        </TraceCollapsibleContent>
      </TraceCollapsible>
      {work}
    </div>
  );
};

const SubagentRows = ({
  task,
  rows,
  sentInto,
}: {
  readonly task: string;
  readonly rows: ReadonlyArray<WorkRow>;
  readonly sentInto: string;
}) => (
  <section
    aria-label={text("session.subagent", { task })}
    className="ml-[calc(--spacing(2)-1px)] flex flex-col gap-1 border-l pl-4"
  >
    <p className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
      <BotIcon aria-hidden className="size-3.5" />
      {text("session.subagent", { task })}
    </p>
    <WorkRows rows={rows} sentInto={sentInto} />
  </section>
);

const RequestLine = ({ request }: { readonly request: HarnessRequest["request"] }) => {
  switch (request._tag) {
    case "Permission":
      return (
        <>
          <span className="shrink-0 font-medium">{request.tool}</span>
          <TraceTitle className="font-mono text-[13px]">{request.asked}</TraceTitle>
        </>
      );
    case "Question":
      return (
        <TraceTitle>
          {text("session.request.questions", {
            headers: request.questions.map((question) => question.header).join(", "),
          })}
        </TraceTitle>
      );
    case "PlanApproval":
      return <TraceTitle>{text("session.request.plan")}</TraceTitle>;
  }
};

const RequestRow = ({
  item,
  request,
}: {
  readonly item: SessionItem;
  readonly request: HarnessRequest;
}) => {
  if (isDecision(item)) {
    return <DecisionView item={item} subagentTask={null} />;
  }
  if (item.closing !== "interrupted" && item.closing !== "cancelled") {
    return null;
  }
  return (
    <div {...itemData(item)} data-state={item.closing}>
      <TraceLine>
        <TraceIcon>
          <HandIcon />
        </TraceIcon>
        <RequestLine request={request.request} />
        <TraceDescription>
          {text(
            item.closing === "cancelled"
              ? "session.request.cancelled"
              : "session.request.unanswerable",
          )}
        </TraceDescription>
      </TraceLine>
    </div>
  );
};

const Row = ({ row, sentInto }: { readonly row: WorkRow; readonly sentInto: string }) => {
  const { item } = row;
  switch (item.content._tag) {
    case "Thinking":
      return <ThinkingRow item={item} thought={item.content.text} />;
    case "ToolCall":
      return <ToolCallRow row={row} call={item.content} sentInto={sentInto} />;
    case "AnswerText":
      return <AnswerTextItem item={item} between />;
    case "HarnessRequest":
      return <RequestRow item={item} request={item.content} />;
    case "UserMessage":
      return <SentInto item={item} caption={sentInto} />;
    case "BackgroundTask":
      return (
        <TaskRow item={item} task={item.content}>
          <SubagentWork rows={row.subagent} sentInto={sentInto} />
        </TaskRow>
      );
    case "TodoList":
      return <TodoListRow item={item} list={item.content} />;
    case "Compaction":
      return <CompactionLine compaction={item.content} />;
    case "AnswerUnconfirmed":
      return <AnswerUnconfirmedLine item={item} turnRuns />;
    case "OtherKind":
      return null;
  }
};

/**
 * A message the user sent into the Turn, as a bubble where it was sent, with its images above
 * it and a line that says so.
 */
export const SentInto = ({
  item,
  caption,
}: {
  readonly item: SessionItem;
  readonly caption: string;
}) =>
  item.content._tag === "UserMessage" ? (
    <Bubble
      id={item.id}
      state={bubbleStateOf(item.closing)}
      sentInto={caption}
      images={<MessageImages images={item.content.images} />}
    >
      {item.content.text}
    </Bubble>
  ) : null;

/** A Background Task's subagent's own rows, on its card; nothing while it has none. */
export const SubagentWork = ({
  rows,
  sentInto,
}: {
  readonly rows: ReadonlyArray<WorkRow>;
  readonly sentInto: string;
}) => (rows.length === 0 ? null : <WorkRows rows={rows} sentInto={sentInto} />);

/** The rows of a Turn's work, each with its `subagent` rows under it, marked as the subagent's. */
export const WorkRows = ({
  rows,
  sentInto,
}: {
  readonly rows: ReadonlyArray<WorkRow>;
  /** The line under a message the user sent into the Turn. */
  readonly sentInto: string;
}) => (
  <Trace className="gap-1">
    {rows.map((row) => (
      <Row key={row.key} row={row} sentInto={sentInto} />
    ))}
  </Trace>
);
