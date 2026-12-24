import { ArrowUpIcon, CornerDownRightIcon, FileDiffIcon, HandIcon, ListTodoIcon, MapIcon, PaperclipIcon, RotateCcwIcon, SquareIcon, TriangleAlertIcon } from "lucide-react"
import { memo, useMemo, useState, type ReactNode } from "react"

import { Button } from "@/components/ui/button"
import { CallBody } from "@/leaf/call-body"
import { Diff, LineCounts } from "@/leaf/diff"
import { ContextRing, HarnessOptionMenu } from "@/leaf/harness-options"
import { Chevron, SessionStateMark, Spinner, StatusMark, SubagentIcon, TodoLines, ToolIcon } from "@/leaf/marks"
import { Markdown } from "@/leaf/markdown"
import { AttachedImages, MessageField, NOT_SENT, useMessageBox } from "@/leaf/message-box"
import { Output } from "@/leaf/output"
import { AnsweredQuestions, RequestAnswers, RequestDetail, RequestQuestions } from "@/leaf/request"
import { SessionList } from "@/leaf/session-list"
import { EmptySession, SidebarHead, SidebarOnlySession, SidebarSheet, stateInSidebar, useOpenedSession } from "@/leaf/sidebar"
import { Raw, TurnDetails } from "@/leaf/turn-details"
import { cn } from "@/lib/utils"
import { useSettings } from "@/prototype/settings"
import { attachImage, takeSuggestion } from "@/session/draft"
import { endOfHunk } from "@/session/diff"
import { isOpen, setOpen, useOpen, useOpenVersion } from "@/session/open-state"
import { stopTurn, useNow, useSidebarProjects } from "@/session/replay"
import {
  clock,
  currentActivity,
  describeTool,
  duration,
  groupToolCalls,
  isQuietRequest,
  pendingRequests,
  requestsByItem,
  rowsPerTurn,
  runningSubagents,
  stateOfSession,
  summarizeTools,
  tokens,
  visibleTurns,
  type PendingRequest,
  type ToolGroup,
} from "@/session/select"
import type { FileChange, HarnessRequest, Session, SessionItem, SessionState, Subagent, ToolCall, Turn } from "@/session/types"

// One line of compact rows, in the order things happened. Nothing is folded away per Turn and there is no side panel.

type Entry = Exclude<SessionItem, ToolCall> | ToolGroup
type Row = { id: string; turnId: string; dim?: boolean; time?: string } & (
  | { row: "item"; item: Entry; requests: Map<string, HarnessRequest>; turn?: Turn; rewoundLabel?: boolean }
  | { row: "live"; turn: Turn }
  | { row: "rewoundFold"; count: number; open: boolean }
)

const rowsOfTurn = rowsPerTurn((turn, session, firstRewound): Row[] => {
  const requests = requestsByItem(turn.items)
  let shownTime = ""
  const rows = groupToolCalls(turn.items).map((item, index): Row => {
    const time = clock(session, item.at)
    const row: Row = {
      row: "item",
      id: `${turn.id}/${item.id}`,
      turnId: turn.id,
      dim: turn.rewound,
      time: time === shownTime ? undefined : time,
      item,
      requests,
      turn: item.kind === "usage" ? turn : undefined,
      rewoundLabel: firstRewound === "first" && index === 0,
    }
    shownTime = time
    return row
  })
  if (turn.status === "working") rows.push({ row: "live", id: `${turn.id}/live`, turnId: turn.id, turn })
  return rows
})

function rowsOf(session: Session, display: ReturnType<typeof useSettings>["rewound"]): Row[] {
  let previous: Turn | undefined
  return visibleTurns(session.turns, display, isOpen).flatMap((entry): Row[] => {
    if (entry.row === "rewoundFold") {
      return [{ row: "rewoundFold", id: entry.id, turnId: entry.turns[0].id, count: entry.turns.length, open: entry.open }]
    }
    const first = entry.turn.rewound && !previous?.rewound ? "first" : ""
    previous = entry.turn
    return rowsOfTurn(entry.turn, session, first)
  })
}

export function VariantB({ session }: { session: Session }) {
  const settings = useSettings()
  const openVersion = useOpenVersion()
  const [shown, setShown] = useState<{ id: string } | null>(null)
  const rows = useMemo(() => {
    void openVersion
    return rowsOf(session, settings.rewound)
  }, [session, settings.rewound, openVersion])
  const state = stateOfSession(session)
  const pending = pendingRequests(session)

  const showPending = ({ request, turn }: PendingRequest) => {
    const holder = turn.items.find((item) => item === request || (item.kind === "subagent" && item.items.includes(request)))
    if (holder) setShown({ id: `${turn.id}/${holder.id}` })
  }

  return (
    <div className="flex h-full min-h-0">
      <aside className="w-72 shrink-0 border-r max-md:hidden">
        <StateSidebar state={state} />
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-10 shrink-0 items-center gap-2 border-b px-4 text-[13px] max-md:h-12 max-md:px-3">
          <SidebarSheet attention>{(close) => <StateSidebar state={state} onPick={close} />}</SidebarSheet>
          {state !== "finished" && <SessionStateMark state={state} />}
          <span className="shrink-0 text-muted-foreground max-md:hidden">{session.project}</span>
          <h1 className="min-w-0 truncate font-medium">{session.title}</h1>
        </header>
        {session.made === "sidebarOnly" ? (
          <SidebarOnlySession />
        ) : (
          <>
            {session.turns.length || session.made !== "new" ? (
              <SessionList
                rows={rows}
                keepsPlace
                showRow={shown}
                jumpLabel={pending.length ? "Waiting for you" : "Latest"}
                jumpClassName={pending.length ? "border-waiting/50 text-waiting" : undefined}
                className="w-full max-w-[64rem] pr-4 pl-3 max-md:px-3"
              >
                {(row) => <RowView row={row} />}
              </SessionList>
            ) : (
              <EmptySession project={session.project} className="w-full max-w-[64rem] px-3 md:pl-[4.75rem]" />
            )}
            <MessageLine session={session} working={state !== "finished"} pending={pending} onShow={showPending} />
          </>
        )}
      </div>
    </div>
  )
}

/** One list across Projects. What needs you comes first. */
function StateSidebar({ state, onPick }: { state: SessionState; onPick?: () => void }) {
  const { opened, openSession } = useOpenedSession()
  const sidebarProjects = useSidebarProjects()
  const entries = sidebarProjects.flatMap((project) => project.sessions.map((entry) => ({ entry, project: project.name, state: stateInSidebar(entry, state) })))
  const groups: [string, SessionState[]][] = [
    ["Waiting for you", ["waiting"]],
    ["Working", ["working"]],
    ["Finished", ["unread", "finished"]],
  ]
  return (
    <nav aria-label="Sessions by state" className="flex h-full min-h-0 flex-col bg-sidebar text-sidebar-foreground">
      <SidebarHead onPick={onPick} />
      <div className="min-h-0 flex-1 overflow-y-auto pb-4">
        {groups.map(([name, states]) => {
          const members = entries.filter((row) => states.includes(row.state)).sort((a, b) => states.indexOf(a.state) - states.indexOf(b.state))
          if (!members.length) return null
          return (
            <section key={name} className="mt-3">
              <h2 className={cn("flex h-7 items-center justify-between px-4 text-xs", name === "Waiting for you" ? "text-waiting" : "text-muted-foreground")}>
                {name} <span className="tabular-nums">{members.length}</span>
              </h2>
              <ul>
                {members.map(({ entry, project, state: entryState }) => (
                  <li key={entry.id}>
                    <button
                      type="button"
                      aria-current={opened === entry.id || undefined}
                      onClick={() => {
                        openSession(entry)
                        onPick?.()
                      }}
                      className="flex min-h-11 w-full items-start gap-2 border-l-2 border-transparent py-1.5 pr-4 pl-3 text-left hover:bg-sidebar-accent/60 aria-current:border-foreground aria-current:bg-sidebar-accent max-md:min-h-13 max-md:py-2"
                    >
                      <span className="mt-0.5 flex">
                        <SessionStateMark state={entryState} />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className={cn("block truncate text-[13px] leading-5", entryState === "unread" && "font-semibold")}>{entry.title}</span>
                        <span className="flex gap-1.5 text-[11px] leading-4 text-muted-foreground">
                          <span className="truncate">{project}</span>·<span className="shrink-0">{entry.harness}</span>
                          <span className="ml-auto shrink-0 tabular-nums">{entry.age}</span>
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )
        })}
      </div>
    </nav>
  )
}

const RowView = memo(function RowView({ row }: { row: Row }) {
  if (row.row === "rewoundFold") {
    return (
      <Line icon={<RotateCcwIcon className="size-3.5" />}>
        <button type="button" onClick={() => setOpen(row.id, !row.open)} className="flex min-h-8 w-full items-center gap-1.5 rounded-md border border-dashed px-2.5 text-[13px] text-muted-foreground hover:text-foreground">
          {row.count} Turns rewound
          <Chevron open={row.open} />
        </button>
      </Line>
    )
  }
  if (row.row === "live") return <LiveLine turn={row.turn} />
  return (
    <div className={cn(row.dim && "opacity-45 hover:opacity-80")}>
      {row.rewoundLabel && (
        <Line icon={<RotateCcwIcon className="size-3.5" />}>
          <span className="text-xs text-muted-foreground">Rewound from here</span>
        </Line>
      )}
      <ItemRow item={row.item} time={row.time} request={requestOf(row.item, row.requests)} rowId={row.id} turn={row.turn} requests={row.requests} />
    </div>
  )
})

function requestOf(item: Entry, requests: Map<string, HarnessRequest>) {
  return item.kind === "toolGroup" ? undefined : requests.get(item.id)
}

/** The grid of the whole variant: time, mark, content. */
function Line({ time, icon, children, className }: { time?: string; icon?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div className={cn("grid grid-cols-[2.75rem_1.25rem_minmax(0,1fr)] gap-x-1.5 py-[3px] max-md:grid-cols-[1.25rem_minmax(0,1fr)]", className)}>
      <span className="pt-1 text-right font-mono text-[10.5px] leading-5 text-muted-foreground/60 tabular-nums max-md:hidden">{time}</span>
      <span className="flex h-7 items-center justify-center text-muted-foreground">{icon}</span>
      <div className="min-w-0">{children}</div>
    </div>
  )
}

const LINE_BUTTON = "flex min-h-7 w-full items-center gap-2 text-left text-[13px] text-muted-foreground hover:text-foreground max-md:min-h-8"

const ItemRow = memo(function ItemRow({
  item,
  time,
  request,
  rowId,
  turn,
  requests,
}: {
  item: Entry
  time?: string
  request?: HarnessRequest
  rowId: string
  turn?: Turn
  requests: Map<string, HarnessRequest>
}) {
  const [open, setRow] = useOpen(rowId)
  switch (item.kind) {
    case "userMessage":
      return (
        <Line time={time} icon={item.whileWorking ? <CornerDownRightIcon className="size-3.5" /> : undefined} className="pt-4 pb-1.5">
          <div className="rounded-md border-l-2 border-foreground/70 bg-foreground/[0.06] px-3 py-2">
            {item.images?.map((image) => <img key={image.alt} src={image.src} alt={image.alt} className="mb-2 max-h-40 rounded-md border" />)}
            {item.text && <p className={cn("text-sm leading-relaxed whitespace-pre-wrap", item.slashCommand && "font-mono text-[13px]")}>{item.text}</p>}
            {item.notSent && <p className="mt-1 text-xs text-muted-foreground">{item.whileWorking ? `Added while Claude was working, ${NOT_SENT}` : NOT_SENT}</p>}
          </div>
        </Line>
      )
    case "assistantText":
      if (!item.text) return null
      return (
        <Line time={time} icon={<span className="size-1.5 rounded-full bg-foreground" />}>
          <Markdown text={item.text} streaming={item.streaming} dense className="py-1 md:[--typeset-size:0.875rem]" />
        </Line>
      )
    case "thinking": {
      if (!item.text && !item.streaming) return null
      const long = item.text.length > 240
      return (
        <Line time={time}>
          <button
            type="button"
            disabled={!long}
            onClick={() => setRow(!open)}
            className={cn("block w-full py-1 text-left text-[13px] leading-5 wrap-break-word whitespace-pre-line text-muted-foreground/75", long && "hover:text-muted-foreground", long && !open && !item.streaming && "line-clamp-2")}
          >
            {item.text.trim() || <span className="shimmer">Thinking{item.tokens ? `, ${tokens(item.tokens)} tokens` : ""}</span>}
          </button>
        </Line>
      )
    }
    case "toolGroup":
      if (item.calls.length === 1) return <CallLine call={item.calls[0]} request={requests.get(item.calls[0].id)} time={time} rowId={rowId} />
      return <GroupLine group={item} requests={requests} time={time} rowId={rowId} />
    case "fileChange":
      return <FileLine item={item} time={time} request={request} />
    case "todoList": {
      const done = item.todos.filter((todo) => todo.status === "completed").length
      return (
        <Line time={time} icon={<ListTodoIcon className="size-3.5" />}>
          <button type="button" aria-expanded={open} onClick={() => setRow(!open)} className={LINE_BUTTON}>
            <span className="min-w-0 truncate">{item.changed}</span>
            <span className="shrink-0 text-xs tabular-nums opacity-70">
              {done} of {item.todos.length} done
            </span>
            <Chevron open={open} />
          </button>
          {open && <TodoLines todos={item.todos} className="py-1.5 text-[13px]" />}
        </Line>
      )
    }
    case "harnessRequest":
      return <RequestRow request={item} time={time} />
    case "proposedPlan":
      return (
        <Line time={time} icon={<MapIcon className="size-3.5" />}>
          <div className="my-1 overflow-hidden rounded-md border">
            <div className={cn("relative px-3 py-2", !open && "max-h-72 overflow-hidden")}>
              <Markdown text={item.text} dense />
              {!open && <div className="absolute inset-x-0 bottom-0 h-16 bg-linear-to-t from-background" />}
            </div>
            <Button variant="ghost" size="sm" className="h-8 w-full rounded-none border-t text-xs text-muted-foreground" onClick={() => setRow(!open)}>
              {open ? "Show less" : "Show the whole plan"}
            </Button>
          </div>
        </Line>
      )
    case "subagent":
      return <SubagentLine item={item} time={time} rowId={rowId} />
    case "notice": {
      const bad = item.notice === "error"
      const strong = item.notice === "usageLimit"
      return (
        <Line time={time} icon={bad || strong || item.notice === "retry" ? <TriangleAlertIcon className={cn("size-3.5", bad && "text-removed", strong && "text-waiting")} /> : undefined}>
          <button type="button" disabled={!item.detail} onClick={() => setRow(!open)} className={cn(LINE_BUTTON, bad && "text-removed", strong && "text-waiting", item.running && "shimmer")}>
            <span className="min-w-0">{item.text}</span>
            {item.detail && <Chevron open={open} />}
          </button>
          {open && item.detail && <Output text={item.detail} lines={24} />}
        </Line>
      )
    }
    case "usage":
      return (
        <Line time={time}>
          <button type="button" aria-expanded={open} onClick={() => setRow(!open)} className="flex min-h-8 w-full items-center gap-2 text-left text-xs text-muted-foreground/80 tabular-nums hover:text-foreground">
            <span className="shrink-0">
              {turn?.status === "interrupted" ? "Stopped after" : "Finished in"} {duration(item.durationMs)}
              <span className="max-sm:hidden">, {tokens(item.tokensOut)} tokens written</span>{item.costUsd !== undefined && `, $${item.costUsd.toFixed(2)}`}
            </span>
            <span className="h-px flex-1 bg-border" />
            <Chevron open={open} />
          </button>
          {open && turn && <TurnDetails turn={turn} className="pb-3" />}
        </Line>
      )
    case "unknown":
      return (
        <Line time={time} icon={<span className="text-[11px]">?</span>}>
          <button type="button" onClick={() => setRow(!open)} className={LINE_BUTTON}>
            <span>
              Unknown message <span className="font-mono text-xs">{item.type}</span>
            </span>
            <Chevron open={open} />
          </button>
          {open && <Raw value={item.raw} />}
        </Line>
      )
    case "suggestedMessage":
      return (
        <Line time={time} icon={<ArrowUpIcon className="size-3.5" />}>
          <button type="button" onClick={() => takeSuggestion(item.text)} className="rounded-md border border-dashed px-3 py-1.5 text-left text-[13px] text-muted-foreground hover:text-foreground">
            {item.text}
          </button>
        </Line>
      )
  }
})

const CallLine = memo(function CallLine({ call, request, time, rowId, nested }: { call: ToolCall; request?: HarnessRequest; time?: string; rowId: string; nested?: boolean }) {
  const [open, setRow] = useOpen(rowId)
  const words = describeTool(call)
  const running = call.status === "running" || call.status === "preparing"
  const line = (
    <>
      <button type="button" aria-expanded={open} onClick={() => setRow(!open)} className={LINE_BUTTON}>
        {nested && <ToolIcon tool={call.tool} className="size-3.5" />}
        <span className={cn("min-w-0 truncate", running && "shimmer")}>
          {running ? words.running : words.verb} <span className={cn(words.mono && "font-mono text-xs")}>{words.target}</span>
        </span>
        {request?.answer?.allowed && <span className="shrink-0 text-[11px] opacity-60">you allowed it</span>}
        <StatusMark status={call.status} />
        <Chevron open={open} />
      </button>
      {call.status === "denied" && request?.answer?.message && !open && <p className="pb-1 text-[13px] text-waiting">“{request.answer.message}”</p>}
      {open && <CallBody call={call} request={request} />}
    </>
  )
  return nested ? (
    <div>{line}</div>
  ) : (
    <Line time={time} icon={<ToolIcon tool={call.tool} className="size-3.5" />}>
      {line}
    </Line>
  )
})

function GroupLine({ group, requests, time, rowId }: { group: ToolGroup; requests: Map<string, HarnessRequest>; time?: string; rowId: string }) {
  const [open, setRow] = useOpen(`${rowId}/group`)
  const running = group.calls.find((call) => call.status === "running" || call.status === "preparing")
  const last = running && describeTool(running)
  return (
    <Line time={time} icon={<ToolIcon tool={group.calls[0].tool} className="size-3.5" />}>
      <button type="button" aria-expanded={open} onClick={() => setRow(!open)} className={LINE_BUTTON}>
        <span className={cn("min-w-0 truncate", running && "shimmer")}>{last ? `${last.running} ${last.target}` : summarizeTools(group.calls)}</span>
        {group.calls.some((call) => call.status === "failed") && <StatusMark status="failed" />}
        <Chevron open={open} />
      </button>
      {open && (
        <div className="border-l pl-3">
          {group.calls.map((call) => (
            <CallLine key={call.id} nested call={call} request={requests.get(call.id)} rowId={`${rowId}/${call.id}`} />
          ))}
        </div>
      )}
    </Line>
  )
}

const FileLine = memo(function FileLine({ item, time, request }: { item: FileChange; time?: string; request?: HarnessRequest }) {
  const settled = ["done", "failed", "denied", "stopped"].includes(item.status)
  // While the text of a file is still arriving, its last lines say more than its first.
  const hunks = item.status === "preparing" && item.hunks[0] ? [endOfHunk(item.hunks[0], 12)] : item.hunks
  return (
    <Line time={time} icon={<FileDiffIcon className="size-3.5" />} className="py-1.5">
      <div className="overflow-hidden rounded-md border">
        <div className="flex min-h-8 items-center gap-2 bg-foreground/[0.03] px-3 text-[13px]">
          <span className="min-w-0 truncate font-mono text-xs">{item.path || "New file"}</span>
          {item.change === "created" && <span className="shrink-0 text-[11px] text-muted-foreground">new</span>}
          {request?.answer?.allowed && <span className="shrink-0 text-[11px] text-muted-foreground/70 max-sm:hidden">you allowed it</span>}
          <StatusMark status={item.status} />
          <LineCounts added={item.added} removed={item.removed} className="ml-auto" />
        </div>
        {hunks.length > 0 && item.status !== "waiting" && <Diff hunks={hunks} path={item.path} lines={12} ready={settled} rebuilt={item.rebuilt} className="border-t" />}
      </div>
    </Line>
  )
})

function RequestRow({ request, time }: { request: HarnessRequest; time?: string }) {
  if (request.status === "answered") {
    if (request.request === "permission") return null
    return (
      <Line time={time} icon={<HandIcon className="size-3.5" />}>
        {request.request === "question" ? (
          <div className="py-1">
            <AnsweredQuestions request={request} />
          </div>
        ) : (
          <p className="py-1 text-[13px] text-muted-foreground">{request.answer?.allowed ? "You approved the plan" : "You kept planning"}</p>
        )}
      </Line>
    )
  }
  return (
    <Line time={time} icon={<HandIcon className="size-4 text-waiting" />} className="py-2">
      <PendingCard request={request} />
    </Line>
  )
}

function PendingCard({ request }: { request: HarnessRequest }) {
  return (
    <section aria-label="Harness Request" className="flex max-w-[46rem] flex-col gap-2.5 rounded-md border-l-2 border-waiting bg-waiting/[0.07] p-3">
      {request.request === "question" ? (
        <RequestQuestions key={request.id} request={request} />
      ) : (
        <>
          <div>
            <p className="text-sm font-medium">{request.title}</p>
            {request.reason && <p className="text-[13px] text-muted-foreground">{request.reason}</p>}
          </div>
          <RequestDetail request={request} lines={12} />
          <RequestAnswers request={request} className="justify-start" />
        </>
      )}
    </section>
  )
}

const SubagentLine = memo(function SubagentLine({ item, time, rowId }: { item: Subagent; time?: string; rowId: string }) {
  const [open, setRow] = useOpen(rowId)
  const [report, setReport] = useOpen(`${rowId}/report`)
  const running = item.status === "running" || item.status === "preparing"
  const requests = requestsByItem(item.items)
  const waiting = item.items.filter((nested): nested is HarnessRequest => nested.kind === "harnessRequest" && nested.status === "pending")
  return (
    <Line time={time} icon={<SubagentIcon task={item.task} className="size-3.5" />}>
      <button type="button" aria-expanded={open} onClick={() => setRow(!open)} className={LINE_BUTTON}>
        <span className="min-w-0 truncate">
          <span className="text-foreground">{item.title}</span>
          <span className="ml-2">
            {running ? (item.activity ?? "Starting") : item.task === "backgroundCommand" ? "background command" : `${item.toolUses ?? 0} tool calls`}
            {item.endedAt && !running ? ` in ${duration(item.endedAt - item.at)}` : ""}
          </span>
        </span>
        <StatusMark status={item.status} />
        <Chevron open={open} />
      </button>
      {waiting.map((request) => (
        <div key={request.id} className="py-1.5">
          <PendingCard request={request} />
        </div>
      ))}
      {open && (
        <div className="-ml-1 border-l pl-1">
          {item.prompt && <Output text={item.prompt} lines={4} className="my-1.5 ml-2" />}
          {groupToolCalls(item.items.slice(0, item.report && item.task === "subagent" ? -1 : undefined))
            .filter((nested) => !(nested.kind === "harnessRequest" && (nested.status === "pending" || isQuietRequest(nested))))
            .map((nested) => (
              <div key={nested.id} className="[&>div]:grid-cols-[1.25rem_minmax(0,1fr)] [&>div>span:first-child]:hidden">
                <ItemRow item={nested} rowId={`${rowId}/${nested.id}`} requests={requests} />
              </div>
            ))}
        </div>
      )}
      {item.report && (open || report) && (
        <div className="pb-2">{item.task === "subagent" ? <Markdown text={item.report} dense className="border-l pl-3" /> : <Output text={item.report} />}</div>
      )}
      {item.report && !open && (
        <button type="button" onClick={() => setReport(!report)} className="min-h-7 text-[13px] text-muted-foreground underline decoration-border underline-offset-4 hover:text-foreground">
          {report ? "Hide the report" : item.task === "subagent" ? "Show the report" : "Show the output"}
        </button>
      )}
    </Line>
  )
})

function LiveLine({ turn }: { turn: Turn }) {
  const now = useNow(true)
  const waiting = turn.items.some((item) => item.kind === "harnessRequest" && item.status === "pending")
  if (waiting) return null
  return (
    <Line icon={<Spinner className="size-3" />}>
      <span className="flex min-h-7 items-center gap-2 text-[13px] text-muted-foreground">
        <span className="min-w-0 truncate">{currentActivity(turn)}</span>
        <span className="shrink-0 tabular-nums opacity-70">{duration(now - turn.startedAt)}</span>
      </span>
    </Line>
  )
}

/** The message box as the last line of the list, not as a card. */
function MessageLine({ session, working, pending, onShow }: { session: Session; working: boolean; pending: PendingRequest[]; onShow: (pending: PendingRequest) => void }) {
  const { text, images, empty, send } = useMessageBox()
  const subagents = runningSubagents(session)
  // A request of a subagent sits further up, at the subagent's row.
  const elsewhere = pending.filter((entry) => entry.request.askedBy)
  const between = working && session.turns.at(-1)?.status !== "working" && subagents.length > 0 && !pending.length
  return (
    <div className="shrink-0 border-t bg-panel">
      <div className="max-w-[64rem] px-3 max-md:px-2 md:pl-[4.75rem]">
        {elsewhere.length > 0 && (
          <button type="button" onClick={() => onShow(elsewhere[0])} className="flex min-h-9 w-full items-center gap-2 border-b text-left text-[13px] text-waiting">
            <HandIcon className="size-3.5 shrink-0" />
            <span className="min-w-0 flex-1 truncate">
              {elsewhere.length > 1 ? `${elsewhere.length} requests of subagents wait for you` : `The subagent “${elsewhere[0].request.askedBy}” waits for you`}
            </span>
            <span className="shrink-0 underline underline-offset-4">Show</span>
          </button>
        )}
        {between && (
          <p className="flex min-h-9 items-center gap-2 border-b text-[13px] text-muted-foreground">
            <Spinner className="size-3" /> {subagents.length === 1 ? `${subagents[0].title}: still working` : `${subagents.length} subagents are still working`}
          </p>
        )}
        <AttachedImages images={images} className="pt-3.5" />
        <div className="flex items-end gap-2 pt-1.5">
          <MessageField
            text={text}
            onSend={send}
            placeholder={working ? "Add something while Claude works" : "Message, or / for a Slash Command"}
            className="field-sizing-content max-h-[30dvh] min-h-9 min-w-0 flex-1 resize-none bg-transparent py-2 text-sm outline-none placeholder:text-muted-foreground/80 max-md:text-base"
          />
          {working && empty ? (
            <Button variant="outline" size="sm" className="mb-0.5 min-h-8 max-md:min-h-9" onClick={stopTurn}>
              <SquareIcon className="size-2.5 fill-current" /> Stop
            </Button>
          ) : (
            <Button size="sm" disabled={empty} onClick={send} className="mb-0.5 min-h-8 max-md:min-h-9">
              Send
            </Button>
          )}
        </div>
        <div className="-ml-2 flex items-center pb-1">
          <Button variant="ghost" size="icon-sm" aria-label="Attach a file" onClick={attachImage} className="text-muted-foreground">
            <PaperclipIcon className="size-3.5" />
          </Button>
          <HarnessOptionMenu option="model" value={session.model} className="text-xs" />
          <HarnessOptionMenu option="thinking" value="high" className="text-xs" />
          <HarnessOptionMenu option="permissionMode" value={session.permissionMode} className="text-xs" />
          <span className="flex-1" />
          <ContextRing used={session.contextTokens} size={session.contextWindow} weekly={session.weeklyLimitUsed} />
        </div>
      </div>
    </div>
  )
}
