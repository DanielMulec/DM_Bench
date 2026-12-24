import {
  ArrowUpIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  FileDiffIcon,
  HandIcon,
  ListTodoIcon,
  MapIcon,
  PlusIcon,
  RotateCcwIcon,
  SquareIcon,
  SquareTerminalIcon,
  TriangleAlertIcon,
} from "lucide-react"
import { memo, useMemo, useState, type ReactNode } from "react"

import { Button } from "@/components/ui/button"
import { CallBody } from "@/leaf/call-body"
import { Diff, LineCounts } from "@/leaf/diff"
import { ContextRing, HarnessOptionMenu } from "@/leaf/harness-options"
import { Chevron, Spinner, StatusMark, SubagentIcon, TodoLines, ToolIcon } from "@/leaf/marks"
import { Markdown } from "@/leaf/markdown"
import { AttachedImages, MessageField, NOT_SENT, useMessageBox } from "@/leaf/message-box"
import { Output } from "@/leaf/output"
import { AnsweredQuestions, RequestAnswers, RequestDetail, RequestQuestions } from "@/leaf/request"
import { SessionList, turnInView } from "@/leaf/session-list"
import { EmptySession, ProjectSidebar, SidebarOnlySession, SidebarSheet } from "@/leaf/sidebar"
import { Raw, TurnDetails } from "@/leaf/turn-details"
import { useMedia } from "@/leaf/use-media"
import { cn } from "@/lib/utils"
import { useSettings } from "@/prototype/settings"
import { endOfHunk } from "@/session/diff"
import { attachImage, takeSuggestion } from "@/session/draft"
import { isOpen, setOpen, useOpen, useOpenVersion } from "@/session/open-state"
import { stopTurn, useNow } from "@/session/replay"
import {
  changedFiles,
  currentActivity,
  describeTool,
  duration,
  partsOfTurn,
  pendingRequests,
  requestsByItem,
  rowsPerTurn,
  runningSubagents,
  stateOfSession,
  tokens,
  visibleTurns,
  type PendingRequest,
} from "@/session/select"
import type { AssistantText, HarnessRequest, Notice, ProposedPlan, Session, SessionItem, Subagent, ToolCall, Turn, UserMessage } from "@/session/types"

// Two panes. Left is only what you and Claude say to each other; right is the work of one Turn, laid out in full.

// ---- what belongs where

type TalkRow = { id: string; turnId: string; dim?: boolean } & (
  | { row: "message"; message: UserMessage; rewoundLabel?: boolean }
  | { row: "text"; item: AssistantText; answer: boolean }
  | { row: "work"; turn: Turn }
  | { row: "answered"; requests: HarnessRequest[] }
  | { row: "pending"; request: HarnessRequest; plan?: ProposedPlan }
  | { row: "plan"; item: ProposedPlan }
  | { row: "notice"; item: Notice }
  | { row: "suggested"; text: string }
  | { row: "rewoundFold"; count: number; open: boolean }
)

const isWork = (item: SessionItem) =>
  item.kind === "toolCall" ||
  item.kind === "fileChange" ||
  item.kind === "thinking" ||
  item.kind === "subagent" ||
  item.kind === "todoList" ||
  item.kind === "unknown" ||
  item.kind === "proposedPlan" ||
  (item.kind === "notice" && (item.notice === "retry" || item.notice === "permissionMode"))

const hasWork = (turn: Turn) => turn.items.some(isWork)

const talkRowsOfTurn = rowsPerTurn((turn, _session, firstRewound): TalkRow[] => {
  const rows: TalkRow[] = []
  const base = (id: string) => ({ id: `${turn.id}/${id}`, turnId: turn.id, dim: turn.rewound })
  const parts = partsOfTurn(turn)
  if (parts.opening) rows.push({ ...base("opening"), row: "message", message: parts.opening, rewoundLabel: firstRewound === "first" })
  if (hasWork(turn)) rows.push({ ...base("work"), row: "work", turn })
  for (const item of turn.items) {
    if (item === parts.opening) continue
    if (item.kind === "userMessage") rows.push({ ...base(item.id), row: "message", message: item })
    else if (item.kind === "assistantText") rows.push({ ...base(item.id), row: "text", item, answer: parts.answer.includes(item) })
    else if (item.kind === "suggestedMessage") rows.push({ ...base(item.id), row: "suggested", text: item.text })
    else if (item.kind === "notice" && item.notice !== "retry" && item.notice !== "permissionMode") rows.push({ ...base(item.id), row: "notice", item })
    else if (item.kind === "harnessRequest") {
      const plan = item.request === "planApproval" ? turn.items.find((other): other is ProposedPlan => other.id === item.about) : undefined
      if (item.status === "pending") rows.push({ ...base(item.id), row: "pending", request: item, plan })
      else if (plan) rows.push({ ...base(item.id), row: "plan", item: plan })
      else {
        const last = rows.at(-1)
        if (last?.row === "answered" && item.request === "permission" && last.requests[0].request === "permission") last.requests.push(item)
        else rows.push({ ...base(item.id), row: "answered", requests: [item] })
      }
    }
  }
  // Subagents ask long after they started, so what they wait for comes last.
  for (const item of turn.items) {
    if (item.kind !== "subagent") continue
    for (const nested of item.items) {
      if (nested.kind === "harnessRequest" && nested.status === "pending") rows.push({ ...base(nested.id), row: "pending", request: nested })
    }
  }
  return rows
})

function talkRows(session: Session, display: ReturnType<typeof useSettings>["rewound"]): TalkRow[] {
  let previous: Turn | undefined
  return visibleTurns(session.turns, display, isOpen).flatMap((entry): TalkRow[] => {
    if (entry.row === "rewoundFold") {
      return [{ row: "rewoundFold", id: entry.id, turnId: entry.turns[0].id, count: entry.turns.length, open: entry.open }]
    }
    const first = entry.turn.rewound && !previous?.rewound ? "first" : ""
    previous = entry.turn
    return talkRowsOfTurn(entry.turn, session, first)
  })
}

type WorkRow = { id: string; turnId: string; item: SessionItem; request?: HarnessRequest; since: number; last: boolean }

function workRowsOf(turn: Turn): WorkRow[] {
  const requests = requestsByItem(turn.items)
  // The todo list is pinned above the timeline; here only its last change counts.
  const items = turn.items.filter((item) => isWork(item) && item.kind !== "todoList")
  return items.map((item, index) => ({
    id: `${turn.id}/work/${item.id}`,
    turnId: turn.id,
    item,
    request: requests.get(item.id),
    since: item.at - turn.startedAt,
    last: index === items.length - 1,
  }))
}

/** The Turn whose work is worth watching: the running one, else one with a running subagent, else the last with work. */
function turnToFollow(session: Session, hideRewound: boolean) {
  const turns = session.turns.filter((turn) => hasWork(turn) && !(hideRewound && turn.rewound))
  const busy = turns.findLast((turn) => turn.items.some((item) => item.kind === "subagent" && item.status === "running"))
  const last = session.turns.at(-1)
  if (last?.status === "working" && hasWork(last)) return last
  return busy ?? turns.at(-1)
}

// ---- the page

export function VariantC({ session }: { session: Session }) {
  const settings = useSettings()
  const openVersion = useOpenVersion()
  const split = useMedia("(min-width: 900px)")
  const [picked, setPicked] = useState<string | null>(turnInView)
  const [tab, setTab] = useState<"conversation" | "work">("conversation")
  const rows = useMemo(() => {
    void openVersion
    return talkRows(session, settings.rewound)
  }, [session, settings.rewound, openVersion])
  const state = stateOfSession(session)
  const pending = pendingRequests(session)
  const followed = turnToFollow(session, settings.rewound === "hidden")
  const selected = session.turns.find((turn) => turn.id === picked) ?? followed
  const turnsWithWork = session.turns.filter((turn) => hasWork(turn) && !(turn.rewound && settings.rewound === "hidden"))
  const pick = (turn: Turn) => {
    setPicked(turn.id === followed?.id ? null : turn.id)
    setTab("work")
  }

  const conversation = (
    <section aria-label="Conversation" className="flex min-h-0 min-w-0 flex-1 flex-col">
      {session.turns.length || session.made !== "new" ? (
        <SessionList
          rows={rows}
          keepsPlace
          jumpLabel={pending.length ? "Waiting for you" : "Latest"}
          jumpClassName={pending.length ? "border-waiting/50 text-waiting" : undefined}
          className="mx-auto w-full max-w-[42rem] px-5 max-md:px-4"
        >
          {(row) => <TalkRowView row={row} selected={split && row.turnId === selected?.id} onPick={pick} />}
        </SessionList>
      ) : (
        <EmptySession project={session.project} className="mx-auto w-full max-w-[42rem] px-6 max-md:px-4" />
      )}
      <Reply session={session} state={state} pending={pending} />
    </section>
  )
  const work = selected ? (
    <Work turn={selected} turns={turnsWithWork} followed={selected === followed} running={state !== "finished"} onPick={pick} onFollow={() => setPicked(null)} />
  ) : (
    <p className="p-6 text-sm text-muted-foreground">No work yet.</p>
  )

  return (
    <div className="flex h-full min-h-0">
      <aside className="w-60 shrink-0 border-r max-lg:hidden">
        <ProjectSidebar state={state} />
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-12 shrink-0 items-center gap-2 border-b px-4 max-lg:px-3">
          <span className="contents lg:hidden [&_button]:md:inline-flex! [&_button]:lg:hidden!">
            <SidebarSheet attention>{(close) => <ProjectSidebar state={state} onPick={close} />}</SidebarSheet>
          </span>
          <h1 className="min-w-0 truncate text-sm font-medium">{session.title}</h1>
        </header>
        {session.made === "sidebarOnly" ? (
          <SidebarOnlySession />
        ) : split ? (
          <div className="flex min-h-0 flex-1">
            <div className="flex min-w-0 flex-[9]">{conversation}</div>
            <div className="flex min-w-0 flex-[11] border-l bg-panel">{work}</div>
          </div>
        ) : (
          <>
            <div role="tablist" aria-label="Pane" className="flex h-11 shrink-0 border-b">
              {(["conversation", "work"] as const).map((name) => (
                <button
                  key={name}
                  type="button"
                  role="tab"
                  aria-selected={tab === name}
                  onClick={() => setTab(name)}
                  className="flex flex-1 items-center justify-center gap-2 border-b-2 border-transparent text-sm text-muted-foreground aria-selected:border-foreground aria-selected:text-foreground"
                >
                  {name === "conversation" ? "Conversation" : `Work${selected ? ` of Turn ${selected.number}` : ""}`}
                  {name === "conversation" && pending.length > 0 && <span className="size-2 rounded-full bg-waiting" />}
                  {name === "work" && state === "working" && <Spinner className="size-3" />}
                </button>
              ))}
            </div>
            {tab === "conversation" ? conversation : <div className="flex min-h-0 flex-1 bg-panel">{work}</div>}
          </>
        )}
      </div>
    </div>
  )
}

// ---- left: the conversation

function TalkRowView({ row, selected, onPick }: { row: TalkRow; selected: boolean; onPick: (turn: Turn) => void }) {
  return <div className={cn(row.dim && "opacity-45 hover:opacity-80")}>{talkContent(row, selected, onPick)}</div>
}

function talkContent(row: TalkRow, selected: boolean, onPick: (turn: Turn) => void): ReactNode {
  switch (row.row) {
    case "message":
      return (
        <div className={cn("pb-2.5", row.message.whileWorking ? "pt-3" : "pt-7")}>
          {row.rewoundLabel && <p className="mb-2 text-xs text-muted-foreground">Rewound from here</p>}
          <p className="mb-1 text-xs font-medium text-muted-foreground">
            {row.message.whileWorking ? "You, while Claude was working" : "You"}
            {row.message.notSent && `, ${NOT_SENT}`}
          </p>
          {row.message.images?.map((image) => <img key={image.alt} src={image.src} alt={image.alt} className="mb-2 max-h-48 rounded-lg border" />)}
          <p className={cn("text-[15px] leading-relaxed font-medium whitespace-pre-wrap", row.message.slashCommand && "font-mono text-sm")}>{row.message.text}</p>
        </div>
      )
    case "work":
      return <WorkButton turn={row.turn} selected={selected} onPick={onPick} />
    case "text":
      if (!row.item.text) return null
      return <Markdown text={row.item.text} streaming={row.item.streaming} dense={!row.answer} className={cn("py-1.5", !row.answer && "text-muted-foreground! md:[--typeset-size:0.875rem]")} />
    case "answered":
      return <Answered rowId={row.id} requests={row.requests} />
    case "pending":
      return <PendingCard request={row.request} plan={row.plan} />
    case "plan":
      return <PlanRow rowId={row.id} plan={row.item} />
    case "notice":
      return <TalkNotice rowId={row.id} notice={row.item} />
    case "suggested":
      return (
        <button type="button" onClick={() => takeSuggestion(row.text)} className="mt-3 flex w-full items-center gap-3 rounded-lg border border-dashed px-3 py-2.5 text-left text-sm text-muted-foreground hover:text-foreground">
          <span className="min-w-0 flex-1">{row.text}</span>
          <ArrowUpIcon className="size-4 shrink-0" />
        </button>
      )
    case "rewoundFold":
      return (
        <button type="button" onClick={() => setOpen(row.id, !row.open)} className="mt-6 flex min-h-10 w-full items-center gap-2 border-y border-dashed text-[13px] text-muted-foreground hover:text-foreground">
          <RotateCcwIcon className="size-3.5" />
          {row.count} Turns rewound
          <Chevron open={row.open} />
        </button>
      )
  }
}

/** Stands where the work happened and opens it on the right. */
const WorkButton = memo(function WorkButton({ turn, selected, onPick }: { turn: Turn; selected: boolean; onPick: (turn: Turn) => void }) {
  const working = turn.status === "working"
  const waiting = turn.items.some((item) => item.kind === "harnessRequest" && item.status === "pending")
  const calls = turn.items.filter((item) => item.kind === "toolCall").length
  const subagents = turn.items.filter((item): item is Subagent => item.kind === "subagent" && item.task === "subagent")
  const files = changedFiles(turn)
  const added = files.reduce((sum, file) => sum + file.added, 0)
  const removed = files.reduce((sum, file) => sum + file.removed, 0)
  const { usage } = partsOfTurn(turn)
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={() => onPick(turn)}
      className={cn(
        "my-2 flex min-h-10 w-full items-center gap-3 rounded-lg border px-3 text-left text-[13px] text-muted-foreground hover:bg-muted/50 max-md:min-h-11",
        selected && "border-foreground/30 bg-muted text-foreground"
      )}
    >
      {waiting ? <HandIcon className="size-3.5 shrink-0 text-waiting" /> : working ? <Spinner /> : <span className="shrink-0 tabular-nums">{duration(usage?.durationMs ?? 0)}</span>}
      {working ? (
        <WorkingWords turn={turn} />
      ) : (
        <span className="flex min-w-0 flex-1 items-center gap-3 overflow-hidden">
          {calls > 0 && (
            <span className="flex shrink-0 items-center gap-1 tabular-nums" title={`${calls} tool calls`}>
              <SquareTerminalIcon className="size-3.5" /> {calls}
            </span>
          )}
          {subagents.length > 0 && (
            <span className="flex shrink-0 items-center gap-1 tabular-nums" title={`${subagents.length} subagents`}>
              <SubagentIcon className="size-3.5" /> {subagents.length}
              {subagents.some((subagent) => subagent.status === "running") && <Spinner className="ml-1 size-3" />}
            </span>
          )}
          {files.length > 0 && (
            <span className="flex shrink-0 items-center gap-1.5 tabular-nums" title={`${files.length} files changed`}>
              <FileDiffIcon className="size-3.5" /> {files.length}
              <LineCounts added={added} removed={removed} />
            </span>
          )}
          {!calls && !files.length && !subagents.length && <span>Thought only</span>}
        </span>
      )}
      <ChevronRightIcon className="size-4 shrink-0 opacity-60" />
    </button>
  )
})

function WorkingWords({ turn }: { turn: Turn }) {
  const now = useNow(true)
  return (
    <span className="flex min-w-0 flex-1 gap-2">
      <span className="min-w-0 truncate">{currentActivity(turn)}</span>
      <span className="shrink-0 tabular-nums opacity-70">{duration(now - turn.startedAt)}</span>
    </span>
  )
}

function Answered({ rowId, requests }: { rowId: string; requests: HarnessRequest[] }) {
  const [open, setRow] = useOpen(rowId)
  if (requests[0].request === "question") {
    return (
      <div className="my-2 rounded-lg border px-3.5 py-3">
        <AnsweredQuestions request={requests[0]} />
      </div>
    )
  }
  const denied = requests.filter((request) => !request.answer?.allowed)
  const allowed = requests.length - denied.length
  const words = [allowed && `allowed ${allowed} ${allowed === 1 ? "request" : "requests"}`, denied.length && `denied ${denied.length}`].filter(Boolean).join(" and ")
  return (
    <div className="py-1 text-[13px] text-muted-foreground">
      <button type="button" aria-expanded={open} onClick={() => setRow(!open)} className="flex min-h-7 items-center gap-1.5 text-left hover:text-foreground">
        <HandIcon className="size-3.5" /> You {words}
        <Chevron open={open} />
      </button>
      {denied.map((request) => (
        <p key={request.id} className="pl-5 text-foreground/85">
          “{request.answer?.message}”
        </p>
      ))}
      {open && (
        <ul className="mt-1 flex flex-col gap-1 border-l pl-3.5">
          {requests.map((request) => (
            <li key={request.id} className="flex gap-2">
              <span className={cn("shrink-0", !request.answer?.allowed && "text-waiting")}>{request.answer?.choice}</span>
              <span className="min-w-0 truncate font-mono text-xs leading-5">{request.detail.split("\n")[0]}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function PendingCard({ request, plan }: { request: HarnessRequest; plan?: ProposedPlan }) {
  return (
    <section aria-label="Harness Request" className="my-3 flex flex-col gap-3 rounded-lg border border-waiting/50 bg-card p-3.5">
      {request.request === "question" ? (
        <RequestQuestions key={request.id} request={request} />
      ) : (
        <>
          <div>
            <p className="text-sm font-medium">{request.title}</p>
            {(request.askedBy || request.reason) && (
              <p className="text-[13px] text-muted-foreground">
                {request.askedBy && `Subagent “${request.askedBy}”. `}
                {request.reason}
              </p>
            )}
          </div>
          {plan && (
            <div className="max-h-[45dvh] overflow-y-auto rounded-md bg-foreground/[0.04] px-3 py-1 [scrollbar-width:thin]">
              <Markdown text={plan.text} dense />
            </div>
          )}
          <RequestDetail request={request} lines={8} />
          <RequestAnswers request={request} />
        </>
      )}
    </section>
  )
}

function PlanRow({ rowId, plan }: { rowId: string; plan: ProposedPlan }) {
  const [open, setRow] = useOpen(rowId)
  return (
    <div className="my-2 rounded-lg border">
      <button type="button" aria-expanded={open} onClick={() => setRow(!open)} className="flex min-h-11 w-full items-center gap-2 px-3.5 text-left text-sm">
        <MapIcon className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate">{/^# (.*)/.exec(plan.text)?.[1] ?? "Plan"}</span>
        <span className={cn("shrink-0 text-xs", plan.status === "approved" ? "text-added" : "text-muted-foreground")}>{plan.status === "approved" ? "you approved it" : "not approved"}</span>
        <Chevron open={open} />
      </button>
      {open && <Markdown text={plan.text} dense className="border-t px-3.5 py-3" />}
    </div>
  )
}

function TalkNotice({ rowId, notice }: { rowId: string; notice: Notice }) {
  const [open, setRow] = useOpen(rowId)
  const colour = notice.notice === "error" ? "text-removed" : notice.notice === "usageLimit" ? "text-waiting" : "text-muted-foreground"
  return (
    <div className="my-2 text-sm">
      <button type="button" disabled={!notice.detail} onClick={() => setRow(!open)} className={cn("flex min-h-8 items-start gap-2 text-left", colour)}>
        {(notice.notice === "error" || notice.notice === "usageLimit") && <TriangleAlertIcon className="mt-0.5 size-4 shrink-0" />}
        <span className={cn(notice.running && "shimmer")}>{notice.text}</span>
        {notice.detail && <Chevron open={open} className="mt-1" />}
      </button>
      {open && notice.detail && <Output text={notice.detail} lines={24} />}
    </div>
  )
}

function Reply({ session, state, pending }: { session: Session; state: ReturnType<typeof stateOfSession>; pending: PendingRequest[] }) {
  const { text, images, empty, send } = useMessageBox()
  const subagents = runningSubagents(session)
  const working = state !== "finished"
  return (
    <div className="mx-auto w-full max-w-[42rem] shrink-0 px-5 pb-2 max-md:px-3">
      {working && session.turns.at(-1)?.status !== "working" && !pending.length && (
        <p className="flex items-center gap-2 pb-2 text-[13px] text-muted-foreground">
          <Spinner className="size-3" /> {subagents.length === 1 ? `${subagents[0].title}: still working` : `${subagents.length} subagents are still working`}
        </p>
      )}
      <div className="rounded-lg border bg-card p-1.5 focus-within:border-foreground/25">
        <AttachedImages images={images} className="px-1.5 pt-2 pb-2.5" />
        <div className="flex items-end gap-1.5">
          <Button variant="ghost" size="icon-sm" aria-label="Attach a file" onClick={attachImage} className="text-muted-foreground max-md:size-9">
            <PlusIcon />
          </Button>
          <MessageField
            text={text}
            onSend={send}
            placeholder={pending.length ? "Or tell Claude what to do instead" : working ? "Add something while Claude works" : session.turns.length ? "Reply to Claude" : "Message Claude"}
            className="field-sizing-content max-h-[30dvh] min-h-8 min-w-0 flex-1 resize-none bg-transparent py-1.5 text-[15px] leading-5 outline-none placeholder:text-muted-foreground/80 max-md:min-h-9 max-md:py-2 max-md:text-base"
          />
          {working && empty ? (
            <Button variant="secondary" size="icon-sm" aria-label="Stop" onClick={stopTurn} className="max-md:size-9">
              <SquareIcon className="size-3 fill-current" />
            </Button>
          ) : (
            <Button size="icon-sm" aria-label="Send" disabled={empty} onClick={send} className="max-md:size-9">
              <ArrowUpIcon />
            </Button>
          )}
        </div>
      </div>
      <div className="-mx-1 flex items-center">
        <HarnessOptionMenu option="model" value={session.model} className="text-xs" />
        <HarnessOptionMenu option="thinking" value="high" className="text-xs" />
        <HarnessOptionMenu option="permissionMode" value={session.permissionMode} className="text-xs" />
        <span className="flex-1" />
        <ContextRing used={session.contextTokens} size={session.contextWindow} weekly={session.weeklyLimitUsed} />
      </div>
    </div>
  )
}

// ---- right: the work of one Turn

function Work({
  turn,
  turns,
  followed,
  running,
  onPick,
  onFollow,
}: {
  turn: Turn
  turns: Turn[]
  followed: boolean
  running: boolean
  onPick: (turn: Turn) => void
  onFollow: () => void
}) {
  const [details, setDetails] = useState(false)
  const index = turns.findIndex((entry) => entry.id === turn.id)
  const rows = workRowsOf(turn)
  const todoList = turn.items.findLast((item) => item.kind === "todoList")
  const todos = todoList?.kind === "todoList" ? todoList.todos : []
  const { usage } = partsOfTurn(turn)
  return (
    <section aria-label={`Work of Turn ${turn.number}`} className={cn("flex min-h-0 min-w-0 flex-1 flex-col", turn.rewound && "[&_[data-session-list]]:opacity-50")}>
      <div className="flex min-h-11 shrink-0 items-center gap-1 border-b pr-2 pl-4 text-[13px]">
        <span className="shrink-0 font-medium max-md:hidden">Turn {turn.number}</span>
        <button type="button" aria-expanded={details} onClick={() => setDetails(!details)} className="flex min-h-8 min-w-0 items-center gap-1 truncate text-muted-foreground hover:text-foreground md:ml-2">
          {turn.rewound && <span>Rewound,</span>}
          {usage ? `${duration(usage.durationMs)}, ${tokens(usage.tokensOut)} tokens written` : <WorkClock turn={turn} />}
          {usage && <Chevron open={details} />}
        </button>
        <span className="flex-1" />
        {!followed && running && (
          <Button variant="outline" size="sm" className="text-xs" onClick={onFollow}>
            Follow live
          </Button>
        )}
        <Button variant="ghost" size="icon-sm" aria-label="Work of the previous Turn" className="max-md:size-10" disabled={index <= 0} onClick={() => onPick(turns[index - 1])}>
          <ChevronLeftIcon />
        </Button>
        <Button variant="ghost" size="icon-sm" aria-label="Work of the next Turn" className="max-md:size-10" disabled={index < 0 || index >= turns.length - 1} onClick={() => onPick(turns[index + 1])}>
          <ChevronRightIcon />
        </Button>
      </div>
      {details && <TurnDetails turn={turn} className="shrink-0 border-b px-4 py-3" />}
      {todos.length > 0 && <PinnedTodos todos={todos} active={turn.status === "working"} />}
      <SessionList key={turn.id} rows={rows} startsAtEnd={turn.status === "working"} className="w-full max-w-[56rem] pr-4 pl-3">
        {(row) => <WorkRowView row={row} />}
      </SessionList>
    </section>
  )
}

function WorkClock({ turn }: { turn: Turn }) {
  const now = useNow(turn.status === "working")
  return <span className="tabular-nums">Working for {duration(now - turn.startedAt)}</span>
}

function PinnedTodos({ todos, active }: { todos: Parameters<typeof TodoLines>[0]["todos"]; active: boolean }) {
  const [open, setTodos] = useOpen("work-todos", true)
  const done = todos.filter((todo) => todo.status === "completed").length
  return (
    <div className="shrink-0 border-b px-4">
      <button type="button" aria-expanded={open} onClick={() => setTodos(!open)} className="flex min-h-9 w-full items-center gap-2 text-left text-[13px] text-muted-foreground hover:text-foreground">
        <ListTodoIcon className="size-3.5" /> Todo list
        <span className="tabular-nums">
          {done} of {todos.length}
        </span>
        <span aria-hidden className="ml-1 h-1 w-24 overflow-hidden rounded-full bg-foreground/10">
          <span className="block h-full origin-left rounded-full bg-added transition-transform duration-300" style={{ transform: `scaleX(${done / todos.length})` }} />
        </span>
        <Chevron open={open} className="ml-auto" />
      </button>
      {open && <TodoLines todos={todos} active={active} className="max-h-[26dvh] gap-1 overflow-y-auto pb-3 text-[13px]" />}
    </div>
  )
}

/** A mark on the line, the time since the Turn began, and the thing itself. */
function Node({ mark, since, last, children }: { mark: ReactNode; since?: number; last?: boolean; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[1.75rem_minmax(0,1fr)] gap-x-2">
      <span className="relative flex flex-col items-center">
        <span className="z-10 mt-0.5 flex size-6 items-center justify-center rounded-full border bg-panel text-muted-foreground [&_svg]:size-3.5">{mark}</span>
        {!last && <span className="absolute top-6 bottom-0 w-px bg-border" />}
      </span>
      <div className="relative min-w-0 pb-4">
        {since !== undefined && <span className="absolute top-1.5 right-0 font-mono text-[10.5px] text-muted-foreground/60 tabular-nums">+{duration(since)}</span>}
        {children}
      </div>
    </div>
  )
}

const WORK_TITLE = "flex min-h-7 max-w-full items-center gap-2 pr-14 text-left text-[13px]"

function WorkRowView({ row }: { row: WorkRow }) {
  return <WorkItem item={row.item} request={row.request} since={row.since} last={row.last} rowId={row.id} />
}

const WorkItem = memo(function WorkItem({ item, request, since, last, rowId }: { item: SessionItem; request?: HarnessRequest; since: number; last: boolean; rowId: string }) {
  switch (item.kind) {
    case "thinking":
      return (
        <Node since={since} last={last} mark={item.streaming ? <Spinner className="size-3" /> : <span className="size-1.5 rounded-full bg-muted-foreground/60" />}>
          <p className="py-1 pr-14 text-[13px] leading-5 wrap-break-word whitespace-pre-line text-muted-foreground">
            {item.text.trim() || <span className={cn(item.streaming && "shimmer")}>Thinking{item.tokens ? `, ${tokens(item.tokens)} tokens` : ""}</span>}
          </p>
        </Node>
      )
    case "toolCall":
      return <WorkCall call={item} request={request} since={since} last={last} rowId={rowId} />
    case "fileChange": {
      const settled = ["done", "failed", "denied", "stopped"].includes(item.status)
      const hunks = item.status === "preparing" && item.hunks[0] ? [endOfHunk(item.hunks[0], 18)] : item.hunks
      return (
        <Node since={since} last={last} mark={<FileDiffIcon />}>
          <div className={WORK_TITLE}>
            <span className="min-w-0 truncate">
              {item.change === "created" ? "Created" : "Edited"} <span className="font-mono text-xs">{item.path}</span>
            </span>
            <LineCounts added={item.added} removed={item.removed} />
            <StatusMark status={item.status} />
          </div>
          {hunks.length > 0 && <Diff hunks={hunks} path={item.path} lines={24} ready={settled} rebuilt={item.rebuilt} className="mt-1 overflow-hidden rounded-md border bg-background/50" />}
        </Node>
      )
    }
    case "subagent":
      return <WorkSubagent item={item} since={since} last={last} rowId={rowId} />
    case "proposedPlan":
      return (
        <Node since={since} last={last} mark={<MapIcon />}>
          <p className={WORK_TITLE}>{item.status === "proposed" ? "Proposed a plan" : item.status === "approved" ? "Proposed a plan, you approved it" : "Proposed a plan"}</p>
        </Node>
      )
    case "notice":
      return (
        <Node since={since} last={last} mark={<TriangleAlertIcon />}>
          <p className={WORK_TITLE}>{item.text}</p>
          {item.detail && <Output text={item.detail} lines={5} />}
        </Node>
      )
    case "unknown":
      return (
        <Node since={since} last={last} mark={<span className="text-[11px]">?</span>}>
          <details className="text-[13px]">
            <summary className="min-h-7 cursor-pointer pt-1 text-muted-foreground">
              Unknown message <span className="font-mono text-xs">{item.type}</span>
            </summary>
            <Raw value={item.raw} />
          </details>
        </Node>
      )
    case "assistantText":
      return (
        <Node since={since} last={last} mark={<span className="size-1.5 rounded-full bg-foreground" />}>
          <Markdown text={item.text} dense className="py-1 pr-14" />
        </Node>
      )
    default:
      return null
  }
})

/** Shows the first lines of the output without being asked; a click shows the command and the rest. */
function WorkCall({ call, request, since, last, rowId }: { call: ToolCall; request?: HarnessRequest; since: number; last: boolean; rowId: string }) {
  const [open, setRow] = useOpen(rowId)
  const words = describeTool(call)
  const running = call.status === "running" || call.status === "preparing"
  const preview = call.name === "ToolSearch" || call.tool === "read" ? "" : (call.output ?? "").trim().split("\n").slice(0, 4).join("\n")
  const denied = call.status === "denied" ? request?.answer?.message : undefined
  return (
    <Node since={since} last={last} mark={running ? <Spinner className="size-3" /> : <ToolIcon tool={call.tool} />}>
      <button type="button" aria-expanded={open} onClick={() => setRow(!open)} className={cn(WORK_TITLE, "hover:text-foreground")}>
        <span className="min-w-0 truncate">
          {running ? words.running : words.verb} <span className={cn(words.mono && "font-mono text-xs")}>{words.target}</span>
        </span>
        {!running && <StatusMark status={call.status} />}
        <Chevron open={open} />
      </button>
      {open ? (
        <CallBody call={call} request={request} lines={24} />
      ) : denied ? (
        <p className="text-[13px] text-waiting">You denied this: “{denied}”</p>
      ) : (
        preview && (
          <pre className={cn("line-clamp-4 font-mono text-[11.5px] leading-[1.125rem] whitespace-pre-wrap wrap-anywhere text-muted-foreground/80", call.status === "failed" && "text-removed")}>{preview.slice(0, 600)}</pre>
        )
      )}
    </Node>
  )
}

function WorkSubagent({ item, since, last, rowId }: { item: Subagent; since: number; last: boolean; rowId: string }) {
  const running = item.status === "running" || item.status === "preparing"
  const [open, setRow] = useOpen(rowId, false)
  const requests = requestsByItem(item.items)
  const nested = item.items.filter((entry) => !(entry.kind === "harnessRequest"))
  const steps = item.report && item.task === "subagent" ? nested.slice(0, -1) : nested
  // While it runs, the last steps are in view; everything opens on a click.
  const shown = open ? steps : running ? steps.slice(-3) : []
  return (
    <Node last={last} mark={<SubagentIcon task={item.task} />}>
      <div className="overflow-hidden rounded-md border bg-background/40">
        <button type="button" aria-expanded={open} onClick={() => setRow(!open)} className="flex min-h-10 w-full items-center gap-2 px-3 text-left text-[13px] hover:bg-muted/40">
          <span className="min-w-0 flex-1">
            <span className="block truncate font-medium">{item.title}</span>
            <span className="block truncate pb-1 text-xs text-muted-foreground">
              {running ? (item.activity ?? "Starting") : item.task === "backgroundCommand" ? "Background command" : `${item.toolUses ?? 0} tool calls`}
              {item.endedAt && !running ? ` in ${duration(item.endedAt - item.at)}` : ""}
            </span>
          </span>
          <StatusMark status={item.status} />
          <Chevron open={open} />
          <span className="font-mono text-[10.5px] text-muted-foreground/60 tabular-nums">+{duration(since)}</span>
        </button>
        {(shown.length > 0 || item.report) && (
          <div className="border-t px-2 pt-2">
            {open && item.prompt && <Output text={item.prompt} lines={5} className="mb-3" />}
            {shown.map((entry, index) => (
              <WorkItem key={entry.id} item={entry} request={requests.get(entry.id)} since={entry.at - item.at} last={index === shown.length - 1} rowId={`${rowId}/${entry.id}`} />
            ))}
            {item.report &&
              (item.task === "backgroundCommand" ? (
                <Output text={item.report} className="mb-2" />
              ) : (
                <div className={cn("relative px-1 pb-2", !open && "max-h-44 overflow-hidden")}>
                  <Markdown text={item.report} dense />
                  {!open && <div className="absolute inset-x-0 bottom-0 h-16 bg-linear-to-t from-panel" />}
                </div>
              ))}
          </div>
        )}
      </div>
    </Node>
  )
}
