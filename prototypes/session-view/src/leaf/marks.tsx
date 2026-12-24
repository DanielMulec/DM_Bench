import {
  BanIcon,
  BotIcon,
  CheckIcon,
  ChevronRightIcon,
  CircleDashedIcon,
  CircleDotIcon,
  FileTextIcon,
  GlobeIcon,
  HandIcon,
  SearchIcon,
  SquareTerminalIcon,
  WrenchIcon,
} from "lucide-react"

import { cn } from "@/lib/utils"
import type { SessionState, Todo, ToolKind, WorkStatus } from "@/session/types"

const TOOL_ICONS = { read: FileTextIcon, edit: FileTextIcon, command: SquareTerminalIcon, search: SearchIcon, web: GlobeIcon, other: WrenchIcon }

export function ToolIcon({ tool, className }: { tool: ToolKind; className?: string }) {
  const Icon = TOOL_ICONS[tool]
  return <Icon className={cn("size-4 shrink-0", className)} />
}

export function Spinner({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        "inline-block size-3.5 shrink-0 animate-spin rounded-full border-[1.5px] border-working/25 border-t-working motion-reduce:animate-none",
        className
      )}
    />
  )
}

/** Only what is not normal gets a mark: running, failed, denied, stopped. */
export function StatusMark({ status }: { status: WorkStatus }) {
  if (status === "running" || status === "preparing") return <Spinner className="size-3" />
  if (status === "waiting") return <HandIcon className="size-3.5 shrink-0 text-waiting" />
  if (status === "failed") return <span className="shrink-0 text-xs text-removed">failed</span>
  if (status === "stopped") return <span className="shrink-0 text-xs text-muted-foreground">stopped</span>
  if (status === "denied") {
    return (
      <span className="flex shrink-0 items-center gap-1 text-xs text-waiting">
        <BanIcon className="size-3" /> denied
      </span>
    )
  }
  return null
}

export function Chevron({ open, className }: { open: boolean; className?: string }) {
  return <ChevronRightIcon className={cn("size-3.5 shrink-0 opacity-60 transition-transform duration-150", open && "rotate-90", className)} />
}

export const STATE_WORDS: Record<SessionState, string> = { working: "Working", waiting: "Waiting for you", unread: "Finished, unread", finished: "Finished" }

export function SessionStateMark({ state }: { state: SessionState }) {
  return (
    <span className="flex size-4 shrink-0 items-center justify-center" title={STATE_WORDS[state]}>
      <span className="sr-only">{STATE_WORDS[state]}</span>
      {state === "working" && <Spinner className="size-3" />}
      {state === "waiting" && <HandIcon className="size-3.5 text-waiting" />}
      {state === "unread" && <span className="size-2 rounded-full bg-unread" />}
    </span>
  )
}

export function TodoMark({ status, active }: { status: Todo["status"]; active?: boolean }) {
  if (status === "completed") return <CheckIcon className="size-3.5 shrink-0 text-added" />
  if (status === "in_progress") return active ? <Spinner className="size-3.5" /> : <CircleDotIcon className="size-3.5 shrink-0 text-working" />
  return <CircleDashedIcon className="size-3.5 shrink-0 text-muted-foreground/60" />
}

export function TodoLines({ todos, active, className }: { todos: Todo[]; active?: boolean; className?: string }) {
  return (
    <ul className={cn("flex flex-col gap-1.5 text-sm", className)}>
      {todos.map((todo) => (
        <li key={todo.key} className="flex items-start gap-2.5">
          <span className="mt-[3px] flex">
            <TodoMark status={todo.status} active={active} />
          </span>
          <span className={cn("min-w-0", todo.status === "completed" && "text-muted-foreground", todo.status === "pending" && "text-muted-foreground")}>
            {todo.text}
          </span>
        </li>
      ))}
    </ul>
  )
}

/** Background work: a subagent or a command that runs on its own. */
export function SubagentIcon({ task = "subagent", className }: { task?: "subagent" | "backgroundCommand"; className?: string }) {
  const Icon = task === "subagent" ? BotIcon : SquareTerminalIcon
  return <Icon className={className} />
}
