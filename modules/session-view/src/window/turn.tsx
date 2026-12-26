/**
 * A Turn in the session view, variant A of the prototype: while it runs, its thinking and
 * tool calls show as rows as they are saved; once it has ended, its work folds behind one
 * line that says how long it worked, with the answer below it. A Harness Request shows as a
 * row only once it can no longer be answered; an answered permission's tool call shows what
 * happened. A Turn that a known reason stopped ends with a notice that names the way out.
 */
import { dateAndTime, text } from "@dm-bench/core/texts";
import type { TextKey } from "@dm-bench/core/texts";
import type {
  HarnessDescription,
  HarnessRequest,
  SessionItem,
  StopReason,
  ToolCall,
  TurnEnd as SavedTurnEnd,
  TurnEndReason,
} from "@dm-bench/core/shapes";
import { Button } from "@dm-bench/ui/button";
import { CodeBlock, CodeBlockContent } from "@dm-bench/ui/code-block";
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
 * What a notice says in DM Bench's words, the command it shows, when it shows one, and whether
 * it offers a new Session.
 */
const noticeOf = (
  stop: StopReason,
  harness: HarnessDescription,
): {
  readonly sentence: string;
  readonly command: string | null;
  readonly offersNewSession: boolean;
} => {
  switch (stop._tag) {
    case "HarnessMissing":
      return {
        sentence: text("session.notice.harnessMissing", { harness: harness.name }),
        command: harness.installCommand,
        offersNewSession: false,
      };
    case "NotSignedIn":
      return {
        sentence: text("session.notice.notSignedIn", { harness: harness.name }),
        command: harness.signInCommand,
        offersNewSession: false,
      };
    case "UsageLimit":
      return {
        sentence: text("session.notice.usageLimit", {
          harness: harness.name,
          resetsAt: dateAndTime(stop.resetsAt),
        }),
        command: null,
        offersNewSession: false,
      };
    case "ConversationGone":
      return {
        sentence: text("session.notice.conversationGone", {
          harness: harness.name,
          setting: harness.conversationRetentionSetting,
        }),
        command: null,
        offersNewSession: true,
      };
  }
};

/** What a notice offers: a new Session in the open Session's Project, opened at once. */
export interface NoticeActions {
  readonly startSession: () => void;
  /** Whether a new Session is being started, during which the offer takes nothing more. */
  readonly starting: boolean;
}

// A Turn that a known reason stopped: the reason and the way out in DM Bench's words, with
// what the Harness Adapter knows of the way out, and the Harness's own words beside them.
// DM Bench runs no command and changes no setting; nothing is sent again by itself.
const Notice = ({
  stop,
  harness,
  words,
  actions,
}: {
  readonly stop: StopReason;
  readonly harness: HarnessDescription;
  readonly words: string | null;
  readonly actions: NoticeActions;
}) => {
  const { command, offersNewSession, sentence } = noticeOf(stop, harness);
  return (
    <div
      data-turn-end="failed"
      data-stop-reason={stop._tag}
      className="flex flex-col gap-2 rounded-lg border border-border px-3 py-2 text-sm text-muted-foreground"
    >
      <p>{sentence}</p>
      {command === null ? null : (
        <CodeBlock>
          <CodeBlockContent className="text-foreground">{command}</CodeBlockContent>
        </CodeBlock>
      )}
      {words === null ? null : <p className="whitespace-pre-wrap text-foreground">{words}</p>}
      {offersNewSession ? (
        <Button
          type="button"
          className="self-start"
          disabled={actions.starting}
          onClick={actions.startSession}
        >
          {text("session.notice.newSession")}
        </Button>
      ) : null}
    </div>
  );
};

// Why a Turn that did not complete ended: a notice when a known reason stopped it and the
// Harness Adapter describes the way out, otherwise the end as it is.
const EndOfTurn = ({
  end,
  harness,
  actions,
}: {
  readonly end: SavedTurnEnd;
  readonly harness: HarnessDescription | null;
  readonly actions: NoticeActions;
}) => {
  if (end.stopReason !== null && harness !== null) {
    return <Notice stop={end.stopReason} harness={harness} words={end.message} actions={actions} />;
  }
  return isNoticed(end.reason) ? <TurnEnd reason={end.reason} words={end.message} /> : null;
};

/**
 * A Turn: its rows while it runs; once ended, its work folded behind one line, then its answer,
 * and, when it did not complete, why.
 */
export const TurnView = ({
  shown,
  harness,
  actions,
}: {
  readonly shown: ShownTurn;
  /** The Harness that sending a message reaches, whose words a notice needs; null when none is. */
  readonly harness: HarnessDescription | null;
  readonly actions: NoticeActions;
}) => {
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
      {end === null ? null : <EndOfTurn end={end} harness={harness} actions={actions} />}
    </div>
  );
};
