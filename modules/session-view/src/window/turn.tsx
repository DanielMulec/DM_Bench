/**
 * A Turn in the session view, variant A of the prototype: while it runs, its thinking and
 * tool calls show as rows as they are saved; once it has ended, its work folds behind one
 * line that says how long it worked, with the answer below it. A Harness Request shows as a
 * row only once it can no longer be answered; an answered permission's tool call shows what
 * happened.
 */
import { text } from "@dm-bench/core/texts";
import type { TextKey } from "@dm-bench/core/texts";
import type { HarnessRequest, SessionItem, ToolCall, TurnEndReason } from "@dm-bench/core/shapes";
import { Message, MessageContent } from "@dm-bench/ui/message";
import {
  Trace,
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceDescription,
  TraceLine,
  TraceTitle,
} from "@dm-bench/ui/trace";

import { turnEnded, workedFor } from "../client.ts";
import type { ShownTurn, WorkRow } from "../client.ts";
import { AnswerText } from "./answer-text.tsx";

/** A span of time in whole seconds, minutes and hours, as the interface says it. */
const duration = (millis: number): string => {
  const seconds = Math.max(0, Math.round(millis / 1000));
  if (seconds < 60) {
    return text("duration.seconds", { seconds: String(seconds) });
  }
  const minutes = Math.floor(seconds / 60);
  return minutes < 60
    ? text("duration.minutes", { minutes: String(minutes), seconds: String(seconds % 60) })
    : text("duration.hours", {
        hours: String(Math.floor(minutes / 60)),
        minutes: String(minutes % 60),
      });
};

// What the attributes of a drawn Session Item say: which item, of which kind, and the
// subagent it is from.
const itemData = (item: SessionItem) => ({
  "data-item-id": item.id,
  "data-kind": item.content._tag,
  ...(item.subagent === null ? null : { "data-subagent": item.subagent.id }),
});

/** The text of an answer, or of the work between tool calls. */
const AnswerTextItem = ({ item }: { readonly item: SessionItem }) =>
  item.content._tag === "AnswerText" ? (
    <Message {...itemData(item)} className={item.subagent === null ? "" : "text-muted-foreground"}>
      <MessageContent>
        <AnswerText text={item.content.text} arriving={item.closing === null} />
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
      <TraceTitle>
        {text(item.closing === null ? "session.thinking" : "session.thought")}
      </TraceTitle>
    </TraceLine>
  );
  return thought.length === 0 ? (
    <div {...itemData(item)}>{line}</div>
  ) : (
    <TraceCollapsible {...itemData(item)}>
      <TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
      <TraceCollapsibleContent className="whitespace-pre-wrap">{thought}</TraceCollapsibleContent>
    </TraceCollapsible>
  );
};

type CallState = "running" | "completed" | "failed" | "refused" | "unfinished";

const callState = (item: SessionItem, call: ToolCall): CallState => {
  if (call.refused) {
    return "refused";
  }
  switch (item.closing) {
    case null:
      return "running";
    case "completed":
    case "failed":
      return item.closing;
    case "interrupted":
    case "cancelled":
      return "unfinished";
  }
};

const stateText = (state: CallState): string | null => {
  switch (state) {
    case "completed":
      return null;
    case "running":
      return text("session.tool.running");
    case "failed":
      return text("session.tool.failed");
    case "refused":
      return text("session.tool.refused");
    case "unfinished":
      return text("session.tool.unfinished");
  }
};

// The tool's name and what it was asked, with how the call stands.
const CallLine = ({ call, state }: { readonly call: ToolCall; readonly state: CallState }) => {
  const said = stateText(state);
  return (
    <TraceLine
      status={state === "running" ? "running" : state === "completed" ? undefined : "error"}
      className="gap-1.5"
    >
      <span className="font-medium text-foreground/80">{call.tool}</span>
      <TraceTitle className="font-mono text-xs">{call.asked}</TraceTitle>
      {said === null ? null : <TraceDescription>{said}</TraceDescription>}
    </TraceLine>
  );
};

const ToolCallRow = ({
  item,
  call,
  subagent,
}: {
  readonly item: SessionItem;
  readonly call: ToolCall;
  readonly subagent: ReadonlyArray<WorkRow>;
}) => {
  const state = callState(item, call);
  const work = subagent.length === 0 ? null : <SubagentRows task={call.asked} rows={subagent} />;
  // A refused call shows the reason at once; it has nothing else to show.
  if (state === "refused") {
    return (
      <div {...itemData(item)} data-state={state} className="flex flex-col gap-0.5">
        <CallLine call={call} state={state} />
        <p className="pl-1 text-xs text-destructive">{call.result}</p>
        {work}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-1.5">
      <TraceCollapsible {...itemData(item)} data-state={state}>
        <TraceCollapsibleTrigger>
          <CallLine call={call} state={state} />
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent>
          <pre className="max-h-64 overflow-auto font-mono text-xs whitespace-pre-wrap">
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

// The rows of a subagent's work, below the tool call that started it, marked as its own.
const SubagentRows = ({
  task,
  rows,
}: {
  readonly task: string;
  readonly rows: ReadonlyArray<WorkRow>;
}) => (
  <section
    aria-label={text("session.subagent", { task })}
    className="ml-1.5 flex flex-col gap-1.5 border-l-2 border-border pl-3"
  >
    <p className="text-xs font-medium text-muted-foreground">
      {text("session.subagent", { task })}
    </p>
    <WorkRows rows={rows} />
  </section>
);

// A Harness Request whose Turn ended before the user answered it. An open one is drawn in
// the place of the message box, and an answered one is not drawn.
const RequestRow = ({
  item,
  request,
}: {
  readonly item: SessionItem;
  readonly request: HarnessRequest;
}) => {
  if (item.closing !== "interrupted" && item.closing !== "cancelled") {
    return null;
  }
  const { asked, tool } = request.request;
  return (
    <div {...itemData(item)} data-state={item.closing}>
      <TraceLine status="error" className="gap-1.5">
        <span className="font-medium text-foreground/80">{tool}</span>
        <TraceTitle className="font-mono text-xs">{asked}</TraceTitle>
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

const Row = ({ row }: { readonly row: WorkRow }) => {
  const { item } = row;
  switch (item.content._tag) {
    case "Thinking":
      return <ThinkingRow item={item} thought={item.content.text} />;
    case "ToolCall":
      return <ToolCallRow item={item} call={item.content} subagent={row.subagent} />;
    case "AnswerText":
      return <AnswerTextItem item={item} />;
    case "HarnessRequest":
      return <RequestRow item={item} request={item.content} />;
    case "UserMessage":
    case "OtherKind":
      return null;
  }
};

const WorkRows = ({ rows }: { readonly rows: ReadonlyArray<WorkRow> }) => (
  <Trace>
    {rows.map((row) => (
      <Row key={row.item.id} row={row} />
    ))}
  </Trace>
);

// What the interface says of a Turn that did not complete, by why it ended: it failed, the
// user stopped it, or DM Bench's stop cut it.
const endTexts = {
  failed: "session.turn.failed",
  interrupted: "session.turn.stopped",
  hostStopped: "session.turn.cut",
} as const satisfies Partial<Record<TurnEndReason, TextKey>>;

const isNoticed = (reason: TurnEndReason): reason is keyof typeof endTexts => reason in endTexts;

// A Turn that did not complete: why, in DM Bench's words, and the Harness's own words beside
// them when it gave any.
const TurnEnd = ({
  reason,
  words,
}: {
  readonly reason: keyof typeof endTexts;
  readonly words: string | null;
}) => (
  <div
    data-turn-end={reason}
    className="flex flex-col gap-1 rounded-lg border border-border px-3 py-2 text-sm text-muted-foreground"
  >
    <p>
      {text(
        reason === "failed" && words === null
          ? "session.turn.failedWithoutWords"
          : endTexts[reason],
      )}
    </p>
    {words === null ? null : <p className="whitespace-pre-wrap text-foreground">{words}</p>}
  </div>
);

/**
 * A Turn: its rows while it runs; once ended, its work folded behind one line, then its answer,
 * and, when it did not complete, why.
 */
export const TurnView = ({ shown }: { readonly shown: ShownTurn }) => {
  if (shown.turn === undefined || !turnEnded(shown)) {
    return (
      <div data-turn={shown.id} data-state="running" className="flex flex-col gap-2">
        <p className="text-sm text-muted-foreground">{text("session.working")}</p>
        <WorkRows rows={shown.work} />
      </div>
    );
  }
  const { end } = shown.turn;
  return (
    <div data-turn={shown.id} data-state="ended" className="flex flex-col gap-3">
      {shown.work.length === 0 && shown.answer.length === 0 ? null : (
        <TraceCollapsible>
          <TraceCollapsibleTrigger>
            <TraceLine>
              <TraceTitle>
                {text("session.workedFor", { duration: duration(workedFor(shown.turn)) })}
              </TraceTitle>
            </TraceLine>
          </TraceCollapsibleTrigger>
          <TraceCollapsibleContent keepMounted>
            <WorkRows rows={shown.work} />
          </TraceCollapsibleContent>
        </TraceCollapsible>
      )}
      {shown.answer.map((item) => (
        <AnswerTextItem key={item.id} item={item} />
      ))}
      {end !== null && isNoticed(end.reason) ? (
        <TurnEnd reason={end.reason} words={end.message} />
      ) : null}
    </div>
  );
};
