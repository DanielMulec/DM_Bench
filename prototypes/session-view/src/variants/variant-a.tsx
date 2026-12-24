import {
  ArrowUpIcon,
  BrainIcon,
  CheckIcon,
  CopyIcon,
  EllipsisIcon,
  FileDiffIcon,
  HandIcon,
  ListTodoIcon,
  PlusIcon,
  RotateCcwIcon,
  ShieldIcon,
  SquareIcon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react"
import { memo, useMemo, useState, type ReactNode } from "react"

import { Bubble, BubbleContent } from "@/components/ui/bubble"
import { Button } from "@/components/ui/button"
import { Message, MessageContent } from "@/components/ui/message"
import { Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet"
import { Trace, TraceCollapsible, TraceCollapsibleContent, TraceCollapsibleTrigger, TraceIcon, TraceLine, TraceTitle } from "@/components/ui/trace"
import { Diff, LineCounts } from "@/leaf/diff"
import { ContextRing, HarnessOptionMenu } from "@/leaf/harness-options"
import { Chevron, StatusMark, SubagentIcon, TodoLines, TodoMark, ToolIcon } from "@/leaf/marks"
import { Markdown } from "@/leaf/markdown"
import { AttachedImages, MessageField, NOT_SENT, useMessageBox } from "@/leaf/message-box"
import { Output } from "@/leaf/output"
import { AnsweredQuestions, RequestAnswers, RequestDetail, RequestQuestions } from "@/leaf/request"
import { SessionList } from "@/leaf/session-list"
import { EmptySession, ProjectSidebar, SidebarOnlySession, SidebarSheet } from "@/leaf/sidebar"
import { Raw, TurnDetails } from "@/leaf/turn-details"
import { useMedia } from "@/leaf/use-media"
import { copyText } from "@/lib/copy-text"
import { cn } from "@/lib/utils"
import { useSettings } from "@/prototype/settings"
import { attachImage, takeSuggestion } from "@/session/draft"
import { isOpen, setOpen, useOpen, useOpenVersion } from "@/session/open-state"
import { stopTurn, useNow } from "@/session/replay"
import {
  changedFiles,
  clock,
  currentActivity,
  describeTool,
  duration,
  isQuietRequest,
  partsOfTurn,
  pathParts,
  pendingRequests,
  requestsByItem,
  rowsPerTurn,
  runningSubagents,
  stateOfSession,
  summarizeWork,
  visibleTurns,
  type ChangedFile,
  type PendingRequest,
} from "@/session/select"
import type { AssistantText, HarnessRequest, Notice, ProposedPlan, Session, SessionItem, Subagent, Turn, UserMessage } from "@/session/types"

// One centred column. The answer is what you read; the work of a finished Turn sits behind one line.

type Panel = { turnId: string; path?: string }
type OpenFile = (turnId: string, path?: string) => void

type Row = { id: string; turnId: string; dim?: boolean } & (
  | { row: "message"; message: UserMessage; rewoundLabel?: boolean }
  | { row: "worked"; turn: Turn; open: boolean }
  | { row: "working"; turn: Turn }
  | { row: "steps"; items: SessionItem[]; requests: Map<string, HarnessRequest>; live: boolean }
  | { row: "text"; item: AssistantText; answer: boolean }
  | { row: "subagent"; item: Subagent }
  | { row: "plan"; item: ProposedPlan }
  | { row: "receipt"; item: HarnessRequest }
  | { row: "notice"; item: Notice }
  | { row: "unknown"; type: string; raw: unknown }
  | { row: "files"; turn: Turn }
  | { row: "footer"; turn: Turn; at: string; answer: string }
  | { row: "suggested"; text: string }
  | { row: "rewoundFold"; foldId: string; count: number; open: boolean }
)

type StepsRow = Extract<Row, { row: "steps" }>

/** Everything between two pieces of text becomes one line, whatever it was. */
function workRows(turn: Turn, items: SessionItem[], dim: boolean | undefined, answers: AssistantText[]): Row[] {
  const rows: Row[] = []
  const requests = requestsByItem(turn.items)
  const base = (id: string) => ({ id: `${turn.id}/${id}`, turnId: turn.id, dim })
  for (const item of items) {
    if (item.kind === "assistantText") rows.push({ ...base(item.id), row: "text", item, answer: answers.includes(item) })
    else if (item.kind === "userMessage") rows.push({ ...base(item.id), row: "message", message: item })
    else if (item.kind === "subagent") rows.push({ ...base(item.id), row: "subagent", item })
    else if (item.kind === "proposedPlan") rows.push({ ...base(item.id), row: "plan", item })
    else if (item.kind === "notice" && item.notice !== "permissionMode") rows.push({ ...base(item.id), row: "notice", item })
    else if (item.kind === "unknown") rows.push({ ...base(item.id), row: "unknown", type: item.type, raw: item.raw })
    else if (item.kind === "harnessRequest") {
      if (item.request === "question" && item.status === "answered") rows.push({ ...base(item.id), row: "receipt", item })
    } else if (item.kind !== "usage" && item.kind !== "suggestedMessage") {
      const last = rows.at(-1)
      if (last?.row === "steps") last.items.push(item)
      else rows.push({ ...base(`steps-${item.id}`), row: "steps", items: [item], requests, live: false })
    }
  }
  if (turn.status === "working") {
    const last = rows.at(-1)
    if (last?.row === "steps") last.live = true
  }
  return rows
}

const rowsOfTurn = rowsPerTurn((turn, session, key): Row[] => {
  const rows: Row[] = []
  const dim = turn.rewound
  const base = (id: string) => ({ id: `${turn.id}/${id}`, turnId: turn.id, dim })
  const parts = partsOfTurn(turn)
  if (parts.opening) rows.push({ ...base("opening"), row: "message", message: parts.opening, rewoundLabel: key.includes("first") })
  if (turn.status === "working") {
    rows.push({ ...base("working"), row: "working", turn })
    rows.push(...workRows(turn, turn.items.filter((item) => item !== parts.opening), dim, parts.answer))
    return rows
  }
  for (const message of parts.added) rows.push({ ...base(message.id), row: "message", message })
  if (parts.work.length) {
    const open = key.includes("open")
    rows.push({ ...base("worked"), row: "worked", turn, open })
    if (open) rows.push(...workRows(turn, parts.work, dim, []))
  }
  for (const item of parts.answer) rows.push({ ...base(item.id), row: "text", item, answer: true })
  for (const item of parts.notices) rows.push({ ...base(item.id), row: "notice", item })
  if (changedFiles(turn).length) rows.push({ ...base("files"), row: "files", turn })
  if (parts.usage) rows.push({ ...base("footer"), row: "footer", turn, at: clock(session, turn.endedAt ?? turn.startedAt), answer: parts.answer.map((item) => item.text).join("\n\n") })
  for (const item of parts.suggestions) {
    if (item.kind === "suggestedMessage") rows.push({ ...base(item.id), row: "suggested", text: item.text })
  }
  return rows
})

function rowsOf(session: Session, display: ReturnType<typeof useSettings>["rewound"]): Row[] {
  let previous: Turn | undefined
  return visibleTurns(session.turns, display, isOpen).flatMap((entry): Row[] => {
    if (entry.row === "rewoundFold") {
      return [{ row: "rewoundFold", id: entry.id, turnId: entry.turns[0].id, foldId: entry.id, count: entry.turns.length, open: entry.open }]
    }
    const { turn } = entry
    const first = turn.rewound && !previous?.rewound ? "first" : ""
    previous = turn
    return rowsOfTurn(turn, session, `${first} ${isOpen(`${turn.id}/worked`) ? "open" : ""}`)
  })
}

export function VariantA({ session }: { session: Session }) {
  const settings = useSettings()
  const openVersion = useOpenVersion()
  const wide = useMedia("(min-width: 1100px)")
  const [panel, setPanel] = useState<Panel | null>(null)
  const rows = useMemo(() => {
    void openVersion
    return rowsOf(session, settings.rewound)
  }, [session, settings.rewound, openVersion])
  const state = stateOfSession(session)
  const pending = pendingRequests(session)
  const turnsWithChanges = session.turns.filter((turn) => changedFiles(turn).length && !(turn.rewound && settings.rewound === "hidden"))
  const openFile: OpenFile = (turnId, path) => setPanel({ turnId, path })
  const panelTurn = panel && turnsWithChanges.find((turn) => turn.id === panel.turnId)

  const changes = panelTurn && (
    <ChangesPanel turns={turnsWithChanges} turn={panelTurn} path={panel.path} onTurn={(turnId) => setPanel({ turnId })} onClose={() => setPanel(null)} />
  )

  return (
    <div className="flex h-full min-h-0">
      <aside className="w-64 shrink-0 border-r max-md:hidden">
        <ProjectSidebar state={state} />
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-12 shrink-0 items-center gap-2 px-4 max-md:px-3">
          <SidebarSheet attention>{(close) => <ProjectSidebar state={state} onPick={close} />}</SidebarSheet>
          <h1 className="min-w-0 truncate text-sm font-medium">{session.title}</h1>
          <Button
            variant="ghost"
            size="sm"
            className="ml-auto text-muted-foreground max-md:size-10"
            disabled={!turnsWithChanges.length}
            aria-pressed={!!panelTurn}
            onClick={() => (panelTurn ? setPanel(null) : openFile(turnsWithChanges.at(-1)!.id))}
          >
            <FileDiffIcon />
            <span className="max-md:sr-only">Changes</span>
          </Button>
        </header>
        {session.made === "sidebarOnly" ? (
          <SidebarOnlySession />
        ) : (
          <>
            {session.turns.length || session.made !== "new" ? (
              <SessionList rows={rows} keepsPlace className="mx-auto w-full max-w-[46rem] px-4">
                {(row) => <RowView row={row} onOpenFile={openFile} />}
              </SessionList>
            ) : (
              <EmptySession project={session.project} className="mx-auto w-full max-w-[46rem] px-7 max-md:px-5" />
            )}
            <Dock session={session} pending={pending} />
          </>
        )}
      </div>
      {wide
        ? changes && <aside className="w-[42%] max-w-[46rem] shrink-0 border-l bg-panel">{changes}</aside>
        : (
          <Sheet open={!!changes} onOpenChange={(open) => !open && setPanel(null)}>
            <SheetContent side="right" showCloseButton={false} className="bottom-11! h-auto! w-full! max-w-none! gap-0 p-0">
              <SheetTitle className="sr-only">Changes</SheetTitle>
              <SheetDescription className="sr-only">The files this Turn changed</SheetDescription>
              {changes}
            </SheetContent>
          </Sheet>
        )}
    </div>
  )
}

const RowView = memo(function RowView({ row, onOpenFile }: { row: Row; onOpenFile: OpenFile }) {
  return <div className={cn(row.dim && "opacity-45 transition-opacity hover:opacity-80")}>{rowContent(row, onOpenFile)}</div>
})

function rowContent(row: Row, onOpenFile: OpenFile): ReactNode {
  switch (row.row) {
    case "message":
      return <MessageRow message={row.message} rewoundLabel={row.rewoundLabel} />
    case "worked":
      return <WorkedLine id={row.id} turn={row.turn} open={row.open} />
    case "working":
      return <WorkingLine turn={row.turn} />
    case "steps":
      return <Steps row={row} onOpenFile={onOpenFile} />
    case "text":
      return <TextRow item={row.item} answer={row.answer} />
    case "subagent":
      return <SubagentRow item={row.item} rowId={row.id} />
    case "plan":
      return <PlanCard plan={row.item} />
    case "receipt":
      return (
        <div className="my-3 rounded-xl border p-3.5">
          <AnsweredQuestions request={row.item} />
        </div>
      )
    case "notice":
      return <NoticeRow notice={row.item} rowId={row.id} />
    case "unknown":
      return <UnknownRow type={row.type} raw={row.raw} rowId={row.id} />
    case "files":
      return <FilesCard files={changedFiles(row.turn)} turnId={row.turnId} onOpenFile={onOpenFile} />
    case "footer":
      return <Footer turn={row.turn} at={row.at} answer={row.answer} />
    case "suggested":
      return (
        <button type="button" onClick={() => takeSuggestion(row.text)} className="mb-2 flex w-full items-center gap-3 rounded-xl border border-dashed px-3.5 py-2.5 text-left text-sm text-muted-foreground hover:bg-muted/50 hover:text-foreground">
          <span className="min-w-0 flex-1">{row.text}</span>
          <ArrowUpIcon className="size-4 shrink-0" />
        </button>
      )
    case "rewoundFold":
      return (
        <button type="button" onClick={() => setOpen(row.foldId, !row.open)} className="my-4 flex w-full items-center gap-3 text-[13px] text-muted-foreground hover:text-foreground">
          <span className="h-px flex-1 bg-border" />
          <RotateCcwIcon className="size-3.5" />
          {row.count} Turns rewound
          <Chevron open={row.open} />
          <span className="h-px flex-1 bg-border" />
        </button>
      )
  }
}

const MessageRow = memo(function MessageRow({ message, rewoundLabel }: { message: UserMessage; rewoundLabel?: boolean }) {
  const [whole, setWhole] = useState(false)
  const long = message.text.length > 700
  return (
    <Message align="end" className="pt-5 pb-4">
      <MessageContent className="items-end gap-1.5">
        {rewoundLabel && <span className="text-xs text-muted-foreground">Rewound from here</span>}
        {message.images?.map((image) => <img key={image.alt} src={image.src} alt={image.alt} className="max-h-56 rounded-xl border" />)}
        {message.text && (
          <Bubble align="end" variant="muted" className="max-w-[85%]">
            <BubbleContent className={cn("rounded-2xl px-4 py-2.5 text-[15px] leading-relaxed whitespace-pre-wrap", message.slashCommand && "font-mono text-sm")}>
              {long && !whole ? `${message.text.slice(0, 520).trimEnd()}…` : message.text}
              {long && (
                <button type="button" className="mt-1 block text-[13px] text-muted-foreground hover:text-foreground" onClick={() => setWhole(!whole)}>
                  {whole ? "Show less" : "Show all"}
                </button>
              )}
            </BubbleContent>
          </Bubble>
        )}
        {(message.whileWorking || message.notSent) && (
          <span className="px-1 text-xs text-muted-foreground">
            {message.notSent ? (message.whileWorking ? `Added while Claude was working, ${NOT_SENT}` : NOT_SENT) : "Sent while Claude was working"}
          </span>
        )}
      </MessageContent>
    </Message>
  )
})

const WorkedLine = memo(function WorkedLine({ id, turn, open }: { id: string; turn: Turn; open: boolean }) {
  const { usage } = partsOfTurn(turn)
  const time = duration(usage?.durationMs ?? (turn.endedAt ?? 0) - turn.startedAt)
  const words = turn.status === "interrupted" ? `You stopped after ${time}` : turn.startedBy === "background" ? `A subagent reported back. Worked for ${time}` : `Worked for ${time}`
  return (
    <button
      type="button"
      aria-expanded={open}
      onClick={() => setOpen(id, !open)}
      className={cn("mb-2 flex min-h-9 w-full items-center gap-1.5 text-left text-sm text-muted-foreground hover:text-foreground", open && "border-b")}
    >
      {words}
      <Chevron open={open} />
    </button>
  )
})

function WorkingLine({ turn }: { turn: Turn }) {
  const now = useNow(true)
  return (
    <div className="mb-2 flex min-h-9 items-center border-b text-sm text-muted-foreground tabular-nums">
      Working for {duration(now - turn.startedAt)}
    </div>
  )
}

const TextRow = memo(function TextRow({ item, answer }: { item: AssistantText; answer: boolean }) {
  if (!item.text) return null
  return <Markdown text={item.text} streaming={item.streaming} className={cn("py-2", !answer && "text-foreground/85")} />
})

function Steps({ row, onOpenFile }: { row: StepsRow; onOpenFile: OpenFile }) {
  const [open, setSteps] = useOpen(row.id)
  const { items, live } = row
  const last = items[items.length - 1]
  const running = live && (last.kind === "thinking" ? !!last.streaming : "status" in last && last.status !== "done")
  const title = live ? (running ? currentActivityOf(items) : `${summarizeWork(items)}`) : summarizeWork(items)
  const firstTool = items.find((item) => item.kind === "toolCall")
  return (
    <TraceCollapsible open={open} onOpenChange={setSteps} className="py-1.5">
      <TraceCollapsibleTrigger className="min-h-7">
        <TraceLine status={running ? "running" : undefined}>
          <TraceIcon>
            {items.some((item) => item.kind === "fileChange") ? (
              <FileDiffIcon />
            ) : firstTool?.kind === "toolCall" ? (
              <ToolIcon tool={firstTool.tool} />
            ) : items.some((item) => item.kind === "todoList") ? (
              <ListTodoIcon />
            ) : (
              <BrainIcon />
            )}
          </TraceIcon>
          <TraceTitle>{title}</TraceTitle>
        </TraceLine>
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent>
        <Trace className="gap-1.5">
          {items.map((item) => (
            <StepLine key={item.id} item={item} request={row.requests.get(item.id)} rowId={`${row.turnId}/${item.id}`} turnId={row.turnId} onOpenFile={onOpenFile} />
          ))}
        </Trace>
      </TraceCollapsibleContent>
    </TraceCollapsible>
  )
}

function currentActivityOf(items: SessionItem[]) {
  return currentActivity({ items } as Turn)
}

/** One step inside an opened line. */
const StepLine = memo(function StepLine({
  item,
  request,
  rowId,
  turnId,
  onOpenFile,
}: {
  item: SessionItem
  request?: HarnessRequest
  rowId: string
  turnId?: string
  onOpenFile?: OpenFile
}) {
  const [open, setLine] = useOpen(rowId)
  if (item.kind === "harnessRequest" && isQuietRequest(item)) return null
  if (item.kind === "fileChange") {
    return (
      <button type="button" onClick={() => onOpenFile?.(turnId ?? "", item.path)} className="flex min-h-7 max-w-full items-center gap-2 text-left text-sm hover:text-foreground">
        <FileDiffIcon className="size-4 shrink-0" />
        <span className="min-w-0 truncate">
          {item.change === "created" ? "Created" : "Edited"} <span className="font-mono text-[13px]">{item.path}</span>
        </span>
        <LineCounts added={item.added} removed={item.removed} />
        <StatusMark status={item.status} />
      </button>
    )
  }
  if (item.kind === "notice") return <span className="text-sm">{item.text}</span>
  if (item.kind === "todoList") {
    return (
      <TraceCollapsible open={open} onOpenChange={setLine}>
        <TraceCollapsibleTrigger className="min-h-7">
          <TraceLine>
            <TraceIcon>
              <ListTodoIcon />
            </TraceIcon>
            <TraceTitle>{item.changed}</TraceTitle>
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent>
          <TodoLines todos={item.todos} />
        </TraceCollapsibleContent>
      </TraceCollapsible>
    )
  }
  if (item.kind === "thinking" || item.kind === "assistantText") {
    const title = item.kind === "assistantText" ? "Wrote" : item.streaming ? "Thinking" : `Thought${item.endedAt && item.endedAt - item.at > 900 ? ` for ${duration(item.endedAt - item.at)}` : ""}`
    return (
      <TraceCollapsible open={open} onOpenChange={setLine}>
        <TraceCollapsibleTrigger className="min-h-7">
          <TraceLine>
            <TraceTitle>
              {title}
              {!open && <span className="ml-2 opacity-60">{item.text.slice(0, 120)}</span>}
            </TraceTitle>
          </TraceLine>
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent>
          <Markdown text={item.text} dense />
        </TraceCollapsibleContent>
      </TraceCollapsible>
    )
  }
  if (item.kind !== "toolCall") return null
  const words = describeTool(item)
  const command = item.name === "Bash" ? String(item.input.command ?? "") : ""
  const denied = request?.answer && !request.answer.allowed ? request.answer.message : undefined
  return (
    <TraceCollapsible open={open} onOpenChange={setLine}>
      <TraceCollapsibleTrigger className="min-h-7">
        <TraceLine>
          <TraceIcon>
            <ToolIcon tool={item.tool} />
          </TraceIcon>
          <TraceTitle>
            {item.status === "running" ? words.running : words.verb} <span className={cn(words.mono && "font-mono text-[13px]")}>{words.target}</span>
          </TraceTitle>
          <StatusMark status={item.status} />
        </TraceLine>
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent className="flex flex-col gap-2">
        {command && <Output text={command} lines={6} className="text-foreground" />}
        {denied ? <p className="text-sm text-waiting">You denied this: “{denied}”</p> : item.output !== undefined && <Output text={item.output} failed={item.status === "failed"} />}
      </TraceCollapsibleContent>
    </TraceCollapsible>
  )
})

const SubagentRow = memo(function SubagentRow({ item, rowId }: { item: Subagent; rowId: string }) {
  const [open, setRow] = useOpen(rowId)
  const requests = requestsByItem(item.items)
  const running = item.status === "running" || item.status === "preparing"
  return (
    <div className="my-1.5 overflow-hidden rounded-xl border">
      <button type="button" aria-expanded={open} onClick={() => setRow(!open)} className="flex min-h-12 w-full items-center gap-3 px-3.5 py-2 text-left hover:bg-muted/40">
        <SubagentIcon task={item.task} className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm">{item.title}</span>
          <span className="block truncate text-xs text-muted-foreground">
            {item.task === "backgroundCommand"
              ? "Background command"
              : running
                ? (item.activity ?? "Starting")
                : `Subagent, ${item.toolUses ?? 0} tool calls`}
            {item.endedAt && !running ? ` in ${duration(item.endedAt - item.at)}` : ""}
          </span>
        </span>
        <StatusMark status={item.status} />
        <Chevron open={open} />
      </button>
      {open && (
        <div className="flex flex-col gap-3 border-t px-3.5 py-3">
          {item.prompt && <Output text={item.prompt} lines={4} />}
          {item.items.length > 0 && (
            <Trace className="gap-1.5 text-muted-foreground">
              {item.items.slice(0, item.report ? -1 : undefined).map((nested) => (
                <StepLine key={nested.id} item={nested} request={requests.get(nested.id)} rowId={`${rowId}/${nested.id}`} />
              ))}
            </Trace>
          )}
          {item.report && (item.task === "subagent" ? <Markdown text={item.report} dense className="border-t pt-3" /> : <Output text={item.report} />)}
        </div>
      )}
    </div>
  )
})

const PlanCard = memo(function PlanCard({ plan }: { plan: ProposedPlan }) {
  const [whole, setWhole] = useState(false)
  return (
    <div className="my-3 overflow-hidden rounded-xl border bg-card">
      <div className="flex h-10 items-center justify-between border-b px-4 text-sm font-medium">
        Plan
        {plan.status === "approved" && (
          <span className="flex items-center gap-1 text-xs font-normal text-added">
            <CheckIcon className="size-3.5" /> approved by you
          </span>
        )}
      </div>
      <div className={cn("relative px-4 py-3", !whole && "max-h-80 overflow-hidden")}>
        <Markdown text={plan.text} />
        {!whole && <div className="absolute inset-x-0 bottom-0 h-20 bg-linear-to-t from-card" />}
      </div>
      <Button variant="ghost" className="h-10 w-full rounded-t-none text-muted-foreground" onClick={() => setWhole(!whole)}>
        {whole ? "Show less" : "Show the whole plan"}
      </Button>
    </div>
  )
})

const NoticeRow = memo(function NoticeRow({ notice, rowId }: { notice: Notice; rowId: string }) {
  const [open, setRow] = useOpen(rowId)
  if (notice.notice === "compaction" || notice.notice === "interrupt") {
    return (
      <div className="my-3">
        <button type="button" disabled={!notice.detail} onClick={() => setRow(!open)} className="flex w-full items-center gap-3 text-[13px] text-muted-foreground">
          <span className="h-px flex-1 bg-border" />
          <span className={cn(notice.running && "shimmer")}>{notice.text}</span>
          {notice.detail && <Chevron open={open} />}
          <span className="h-px flex-1 bg-border" />
        </button>
        {open && notice.detail && <Output text={notice.detail} lines={24} className="mt-3" />}
      </div>
    )
  }
  const strong = notice.notice === "error" || notice.notice === "usageLimit"
  return (
    <div className={cn("my-2 flex gap-3 rounded-xl border px-3.5 py-3 text-sm", notice.notice === "error" && "border-removed/35", notice.notice === "usageLimit" && "border-waiting/40")}>
      <TriangleAlertIcon className={cn("mt-0.5 size-4 shrink-0", notice.notice === "error" ? "text-removed" : strong ? "text-waiting" : "text-muted-foreground")} />
      <div className="min-w-0">
        <p>{notice.text}</p>
        {notice.detail && <p className="mt-1 text-[13px] whitespace-pre-wrap wrap-anywhere text-muted-foreground">{notice.detail}</p>}
      </div>
    </div>
  )
})

function UnknownRow({ type, raw, rowId }: { type: string; raw: unknown; rowId: string }) {
  const [open, setRow] = useOpen(rowId)
  return (
    <div className="py-1.5 text-sm text-muted-foreground">
      <button type="button" onClick={() => setRow(!open)} className="flex min-h-7 items-center gap-1.5 hover:text-foreground">
        Unknown message <span className="font-mono text-[13px]">{type}</span>
        <Chevron open={open} />
      </button>
      {open && <Raw value={raw} />}
    </div>
  )
}

const FilesCard = memo(function FilesCard({ files, turnId, onOpenFile }: { files: ChangedFile[]; turnId: string; onOpenFile: OpenFile }) {
  const [all, setAll] = useState(false)
  const shown = all ? files : files.slice(0, 4)
  const added = files.reduce((sum, file) => sum + file.added, 0)
  const removed = files.reduce((sum, file) => sum + file.removed, 0)
  return (
    <div className="mt-3 mb-1 overflow-hidden rounded-xl border bg-card">
      <div className="flex min-h-12 items-center gap-2.5 px-3.5">
        <span className="text-sm font-medium">{files.length === 1 ? "1 file changed" : `${files.length} files changed`}</span>
        <LineCounts added={added} removed={removed} />
        <Button variant="outline" size="sm" className="ml-auto min-h-8" onClick={() => onOpenFile(turnId)}>
          Show changes
        </Button>
      </div>
      <ul className="border-t py-1">
        {shown.map((file) => {
          const { folder, name } = pathParts(file.path)
          return (
            <li key={file.path}>
              <button type="button" onClick={() => onOpenFile(turnId, file.path)} className="flex min-h-9 w-full items-center gap-2 px-3.5 text-left text-[13px] hover:bg-muted/50 max-md:min-h-11">
                <span className="min-w-0 truncate">
                  <span className="text-muted-foreground">{folder}</span>
                  {name}
                </span>
                {file.created && <span className="shrink-0 text-xs text-muted-foreground">new</span>}
                <LineCounts added={file.added} removed={file.removed} className="ml-auto" />
              </button>
            </li>
          )
        })}
      </ul>
      {files.length > 4 && (
        <Button variant="ghost" size="sm" className="h-9 w-full rounded-t-none text-muted-foreground" onClick={() => setAll(!all)}>
          {all ? "Show less" : `Show ${files.length - 4} more`}
        </Button>
      )}
    </div>
  )
})

const Footer = memo(function Footer({ turn, at, answer }: { turn: Turn; at: string; answer: string }) {
  const [details, setDetails] = useState(false)
  const [copied, setCopied] = useState(false)
  return (
    <div className="mb-2 -ml-2 text-muted-foreground">
      <div className="flex h-9 items-center">
        {answer && (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={copied ? "Copied" : "Copy the answer"}
            onClick={() => {
              void copyText(answer).then(setCopied)
              setTimeout(() => setCopied(false), 2000)
            }}
          >
            {copied ? <CheckIcon /> : <CopyIcon />}
          </Button>
        )}
        <Button variant="ghost" size="icon-sm" aria-label="Usage of this Turn" aria-expanded={details} onClick={() => setDetails(!details)}>
          <EllipsisIcon />
        </Button>
        <span className="ml-1 text-xs tabular-nums">{copied ? "Copied" : at}</span>
      </div>
      {details && <TurnDetails turn={turn} className="mt-1 mb-3 ml-2 rounded-xl border p-3.5 text-foreground" />}
    </div>
  )
})

function ChangesPanel({ turns, turn, path, onTurn, onClose }: { turns: Turn[]; turn: Turn; path?: string; onTurn: (id: string) => void; onClose: () => void }) {
  const files = changedFiles(turn)
  const ordered = path ? [...files].sort((a, b) => Number(b.path === path) - Number(a.path === path)) : files
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b pr-2 pl-4">
        <span className="text-sm font-medium">Changes</span>
        <select
          aria-label="Turn"
          value={turn.id}
          onChange={(event) => onTurn(event.target.value)}
          className="h-8 min-w-0 flex-1 truncate rounded-md bg-transparent px-1 text-[13px] text-muted-foreground"
        >
          {turns.map((entry) => (
            <option key={entry.id} value={entry.id}>
              Turn {entry.number}: {partsOfTurn(entry).opening?.text.slice(0, 48) ?? "after a subagent"}
            </option>
          ))}
        </select>
        <Button variant="ghost" size="icon-sm" className="max-md:size-10" aria-label="Close changes" onClick={onClose}>
          <XIcon />
        </Button>
      </div>
      <div key={`${turn.id}-${path}`} className="min-h-0 flex-1 overflow-y-auto overscroll-contain [scrollbar-width:thin]">
        {ordered.map((file) => (
          <FileSection key={file.path} file={file} openAtFirst={!path || file.path === path} />
        ))}
      </div>
    </div>
  )
}

function FileSection({ file, openAtFirst }: { file: ChangedFile; openAtFirst: boolean }) {
  const [open, setFile] = useState(openAtFirst)
  const { folder, name } = pathParts(file.path)
  return (
    <section className="border-b">
      <button type="button" aria-expanded={open} onClick={() => setFile(!open)} className="sticky top-0 z-10 flex min-h-10 w-full items-center gap-2 bg-panel px-4 text-left text-[13px] max-md:min-h-11 max-md:bg-popover">
        <Chevron open={open} />
        <span className="min-w-0 truncate">
          <span className="text-muted-foreground">{folder}</span>
          {name}
        </span>
        <LineCounts added={file.added} removed={file.removed} className="ml-auto" />
      </button>
      {open && <Diff hunks={file.hunks} path={file.path} lines={90} rebuilt={file.changes.some((change) => change.rebuilt)} className="border-t" />}
    </section>
  )
}

/** The bottom of the column: the todo list, and either the message box or what the Harness is waiting for. */
function Dock({ session, pending }: { session: Session; pending: PendingRequest[] }) {
  const working = session.turns.at(-1)?.status === "working"
  const subagents = runningSubagents(session)
  const unfinished = session.todos.some((todo) => todo.status !== "completed")
  return (
    <div className="mx-auto w-full max-w-[46rem] shrink-0 px-4 pb-3 max-md:px-2 max-md:pb-2">
      {unfinished && <DockedTodos session={session} active={working} />}
      {!working && subagents.length > 0 && !pending.length && (
        <p className="shimmer px-3 pb-2 text-[13px] text-muted-foreground">
          {subagents.length === 1 ? `${subagents[0].title}: still working` : `${subagents.length} subagents are still working`}
        </p>
      )}
      {pending.length ? <RequestInPlace pending={pending} /> : <MessageBox session={session} working={working || subagents.length > 0} />}
    </div>
  )
}

function DockedTodos({ session, active }: { session: Session; active: boolean }) {
  const [open, setTodos] = useOpen("docked-todos")
  const done = session.todos.filter((todo) => todo.status === "completed").length
  const current = session.todos.find((todo) => todo.status === "in_progress") ?? session.todos.find((todo) => todo.status === "pending")
  return (
    <div className="mx-3 rounded-t-xl border border-b-0 bg-panel max-md:mx-2">
      <button type="button" aria-expanded={open} onClick={() => setTodos(!open)} className="flex min-h-10 w-full items-center gap-2.5 px-3.5 text-left text-[13px]">
        {open || !current ? <ListTodoIcon className="size-3.5" /> : <TodoMark status={current.status} active={active} />}
        <span className="min-w-0 flex-1 truncate">{open ? "Todo list" : current?.text}</span>
        <span className="shrink-0 text-muted-foreground tabular-nums">
          {done} of {session.todos.length}
        </span>
        <Chevron open={open} className={cn(!open && "-rotate-90")} />
      </button>
      {open && <TodoLines todos={session.todos} active={active} className="max-h-[32dvh] overflow-y-auto px-3.5 pb-3 text-[13px]" />}
    </div>
  )
}

function RequestInPlace({ pending }: { pending: PendingRequest[] }) {
  const { request } = pending[0]
  return (
    <section aria-label="Harness Request" className="flex flex-col gap-3 rounded-2xl border border-waiting/40 bg-card p-4 shadow-lg max-md:p-3">
      {request.request === "question" ? (
        <RequestQuestions key={request.id} request={request} />
      ) : (
        <>
          <div className="flex items-start gap-2.5">
            <HandIcon className="mt-0.5 size-4 shrink-0 text-waiting" />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium">{request.title}</p>
              {(request.reason || request.askedBy) && (
                <p className="text-[13px] text-muted-foreground">
                  {request.askedBy && `Subagent “${request.askedBy}”. `}
                  {request.reason}
                </p>
              )}
            </div>
            {pending.length > 1 && <span className="shrink-0 text-xs text-muted-foreground">1 of {pending.length}</span>}
          </div>
          <RequestDetail request={request} />
          <RequestAnswers request={request} />
        </>
      )}
    </section>
  )
}

function MessageBox({ session, working }: { session: Session; working: boolean }) {
  const { text, images, empty, send } = useMessageBox()
  return (
    <div className="rounded-2xl border bg-card shadow-lg focus-within:border-foreground/25">
      <AttachedImages images={images} className="px-4 pt-4" />
      <MessageField
        text={text}
        onSend={send}
        placeholder={working ? "Add something while Claude works" : "Message Claude, or / for a Slash Command"}
        className="field-sizing-content max-h-[30dvh] min-h-11 w-full resize-none bg-transparent px-4 pt-3 text-[15px] outline-none placeholder:text-muted-foreground/80"
      />
      <div className="flex items-center gap-0.5 px-2 pb-2">
        <Button variant="ghost" size="icon-sm" aria-label="Attach a file" onClick={attachImage} className="text-muted-foreground max-md:size-9">
          <PlusIcon />
        </Button>
        <HarnessOptionMenu option="permissionMode" value={session.permissionMode} icon={<ShieldIcon className="size-3.5" />} hideName />
        <span className="flex-1" />
        <ContextRing used={session.contextTokens} size={session.contextWindow} weekly={session.weeklyLimitUsed} />
        <HarnessOptionMenu option="model" value={session.model} />
        <HarnessOptionMenu option="thinking" value="high" className="max-sm:px-1" />
        {working && empty ? (
          <Button size="icon-sm" aria-label="Stop" onClick={stopTurn} className="ml-1 rounded-full max-md:size-9">
            <SquareIcon className="size-3 fill-current" />
          </Button>
        ) : (
          <Button size="icon-sm" aria-label="Send" disabled={empty} onClick={send} className="ml-1 rounded-full max-md:size-9">
            <ArrowUpIcon />
          </Button>
        )}
      </div>
    </div>
  )
}
