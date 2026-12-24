import { insideProject, tokens } from "./recording.ts"
import type {
  AssistantText,
  FileChange,
  HarnessRequest,
  Hunk,
  Notice,
  Session,
  SessionItem,
  SessionState,
  Subagent,
  ToolCall,
  Turn,
  Usage,
  UserMessage,
} from "./types.ts"

export { tokens }

export type RewoundDisplay = "hidden" | "fold" | "dimmed"

function cached<K extends object, V>(compute: (key: K) => V) {
  const cache = new WeakMap<K, V>()
  return (key: K) => {
    let value = cache.get(key)
    if (value === undefined) {
      value = compute(key)
      cache.set(key, value)
    }
    return value
  }
}

/** A Turn taken apart: what the user said, the work, and the answer it ends with. */
export const partsOfTurn = cached((turn: Turn) => {
  const items = turn.items
  const opening = items.find((item): item is UserMessage => item.kind === "userMessage" && !item.whileWorking)
  const added = items.filter((item): item is UserMessage => item.kind === "userMessage" && !!item.whileWorking)
  const usage = items.findLast((item): item is Usage => item.kind === "usage")
  const suggestions = items.filter((item) => item.kind === "suggestedMessage")
  const notices = items.filter(
    (item): item is Notice => item.kind === "notice" && item.notice !== "permissionMode" && item.notice !== "retry"
  )
  const answer: AssistantText[] = []
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index]
    if (item.kind === "assistantText") answer.unshift(item)
    else if (item.kind === "userMessage" && item.notSent) continue
    else if (item.kind !== "usage" && item.kind !== "notice" && item.kind !== "suggestedMessage") break
  }
  const work = items.filter(
    (item) =>
      item.kind !== "userMessage" &&
      item.kind !== "usage" &&
      item.kind !== "suggestedMessage" &&
      !(item.kind === "notice" && notices.includes(item)) &&
      !(item.kind === "assistantText" && answer.includes(item))
  )
  return { opening, added, work, answer, notices, usage, suggestions }
})

export type ToolGroup = { kind: "toolGroup"; id: string; at: number; calls: ToolCall[] }

/** Consecutive tool calls become one group. An allowed permission belongs to its tool call, so it does not split a group. */
export function groupToolCalls<T extends SessionItem>(items: T[]): (Exclude<T, ToolCall> | ToolGroup)[] {
  const rows: (Exclude<T, ToolCall> | ToolGroup)[] = []
  for (const item of items) {
    if (item.kind === "harnessRequest" && isQuietRequest(item)) continue
    const last = rows.at(-1)
    if (item.kind !== "toolCall") rows.push(item as Exclude<T, ToolCall>)
    else if (last?.kind === "toolGroup") rows[rows.length - 1] = { ...last, calls: [...last.calls, item] }
    else rows.push({ kind: "toolGroup", id: `group-${item.id}`, at: item.at, calls: [item] })
  }
  return rows
}

/** A permission that was given needs no row of its own: the tool call that follows from it says so. */
export function isQuietRequest(request: HarnessRequest) {
  return request.request === "permission" && request.status === "answered" && !!request.answer?.allowed
}

export const requestsByItem = cached((items: SessionItem[]) => {
  const map = new Map<string, HarnessRequest>()
  for (const item of items) if (item.kind === "harnessRequest") map.set(item.about, item)
  return map
})

export type ChangedFile = { path: string; created: boolean; added: number; removed: number; changes: FileChange[]; hunks: Hunk[] }

export const changedFiles = cached((turn: Turn): ChangedFile[] => {
  const files = new Map<string, ChangedFile>()
  for (const item of turn.items) {
    if (item.kind !== "fileChange" || item.status !== "done" || !insideProject(item.path)) continue
    const file = files.get(item.path) ?? { path: item.path, created: false, added: 0, removed: 0, changes: [], hunks: [] }
    file.changes.push(item)
    file.hunks.push(...item.hunks)
    file.added += item.added
    file.removed += item.removed
    file.created ||= item.change === "created"
    files.set(item.path, file)
  }
  return [...files.values()]
})

/** While a Session streams, only its last Turn changes. The rows of all others are built once. */
export function rowsPerTurn<Row>(build: (turn: Turn, session: Session, key: string) => Row[]) {
  const cache = new WeakMap<Turn, { key: string; rows: Row[] }>()
  return (turn: Turn, session: Session, key: string) => {
    const known = cache.get(turn)
    if (known?.key === key) return known.rows
    const rows = build(turn, session, key)
    cache.set(turn, { key, rows })
    return rows
  }
}

export type PendingRequest = { request: HarnessRequest; turn: Turn }

const pendingInTurn = cached((turn: Turn): PendingRequest[] => {
  const pending: PendingRequest[] = []
  const walk = (items: SessionItem[]) => {
    for (const item of items) {
      if (item.kind === "harnessRequest" && item.status === "pending") pending.push({ request: item, turn })
      if (item.kind === "subagent") walk(item.items)
    }
  }
  walk(turn.items)
  return pending
})
export function pendingRequests(session: Session) {
  return session.turns.flatMap(pendingInTurn)
}

const runningInTurn = cached((turn: Turn) =>
  turn.items.filter((item): item is Subagent => item.kind === "subagent" && item.status === "running")
)
export function runningSubagents(session: Session) {
  return session.turns.flatMap(runningInTurn)
}

export function stateOfSession(session: Session): SessionState {
  if (pendingRequests(session).length) return "waiting"
  if (session.turns.at(-1)?.status === "working" || runningSubagents(session).length) return "working"
  return "finished"
}

export type TurnRow = { row: "turn"; turn: Turn } | { row: "rewoundFold"; id: string; turns: Turn[]; open: boolean }

/** The Turns to draw, with rewound ones hidden, behind one fold row, or in place. */
export function visibleTurns(turns: Turn[], display: RewoundDisplay, isOpen: (id: string) => boolean): TurnRow[] {
  const rows: TurnRow[] = []
  for (const turn of turns) {
    if (!turn.rewound || display === "dimmed") {
      rows.push({ row: "turn", turn })
      continue
    }
    if (display === "hidden") continue
    const previous = turns[turns.indexOf(turn) - 1]
    if (previous?.rewound) {
      const fold = rows.findLast((row) => row.row === "rewoundFold")
      if (fold?.row === "rewoundFold") {
        fold.turns.push(turn)
        if (fold.open) rows.push({ row: "turn", turn })
        continue
      }
    }
    const id = `rewound-${turn.id}`
    const open = isOpen(id)
    rows.push({ row: "rewoundFold", id, turns: [turn], open })
    if (open) rows.push({ row: "turn", turn })
  }
  return rows
}

// ---- words

export function duration(ms: number) {
  const seconds = Math.max(0, Math.round(ms / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}

export function clock(session: Session, at: number) {
  const time = new Date(session.epoch + at)
  return `${String(time.getHours()).padStart(2, "0")}:${String(time.getMinutes()).padStart(2, "0")}`
}

const text = (value: unknown) => (typeof value === "string" ? value : "")

export type ToolWords = { verb: string; running: string; target: string; mono?: boolean }

export function describeTool(call: ToolCall): ToolWords {
  const { input } = call
  switch (call.name) {
    case "Bash": {
      const description = text(input.description)
      const command = text(input.command)
      if (call.tool === "search" && !description) return { verb: "Searched", running: "Searching", target: command, mono: true }
      // Claude Code describes most commands in words, "Run the tests". That reads better than the command, which is one click away.
      return description
        ? { verb: "", running: "", target: description }
        : { verb: "Ran", running: "Running", target: command, mono: !!command }
    }
    case "Read":
      return { verb: "Read", running: "Reading", target: text(input.file_path).replace("/Users/dev/dm-bench/", ""), mono: true }
    case "WebSearch":
      return { verb: "Searched the web for", running: "Searching the web for", target: text(input.query) }
    case "WebFetch":
      return { verb: "Read", running: "Reading", target: text(input.url).replace(/^https?:\/\//, "") }
    case "ToolSearch":
      return { verb: "Loaded", running: "Loading", target: text(input.query).replace("select:", "").replaceAll(",", ", ") }
    case "SendMessage":
      return { verb: "Wrote to a subagent:", running: "Writing to a subagent:", target: text(input.summary) }
    default:
      return { verb: "Used", running: "Using", target: call.name }
  }
}

/** "Ran 3 commands, read 2 files" */
export function summarizeTools(calls: ToolCall[]) {
  const counts = new Map<string, number>()
  for (const call of calls) {
    const key = call.status === "denied" ? "denied" : call.name === "WebFetch" ? "page" : call.name === "SendMessage" ? "message" : call.tool
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  const words: Record<string, (n: number) => string> = {
    command: (n) => `ran ${n === 1 ? "a command" : `${n} commands`}`,
    search: (n) => `searched ${n === 1 ? "the code" : `the code ${n} times`}`,
    read: (n) => `read ${n === 1 ? "a file" : `${n} files`}`,
    page: (n) => `read ${n === 1 ? "a web page" : `${n} web pages`}`,
    web: (n) => `searched the web${n === 1 ? "" : ` ${n} times`}`,
    message: () => "wrote to a subagent",
    other: (n) => (n === 1 ? "loaded a tool" : `loaded tools ${n} times`),
    edit: (n) => `edited ${n} files`,
    denied: (n) => (n === 1 ? "one was denied" : `${n} were denied`),
  }
  const sentence = [...counts].map(([key, n]) => words[key](n)).join(", ")
  return sentence[0].toUpperCase() + sentence.slice(1)
}

/** What the Harness is doing right now, for the working state. */
export function currentActivity(turn: Turn): string {
  const item = turn.items.findLast((entry) => entry.kind !== "harnessRequest" && entry.kind !== "usage")
  switch (item?.kind) {
    case "thinking":
      return item.streaming ? "Thinking" : "Working"
    case "assistantText":
      return item.streaming ? "Writing" : "Working"
    case "toolCall": {
      if (item.status === "done" || item.status === "failed" || item.status === "denied") return "Working"
      const words = describeTool(item)
      return `${words.running} ${words.target}`.trim()
    }
    case "fileChange":
      return item.status === "done" ? "Working" : `${item.change === "created" ? "Writing" : "Editing"} ${item.path}`
    case "subagent":
      return "Working with subagents"
    case "notice":
      return item.running ? item.text : "Working"
    case "proposedPlan":
      return "Writing a plan"
    default:
      return "Working"
  }
}

export function pathParts(path: string) {
  const slash = path.lastIndexOf("/")
  return { folder: path.slice(0, slash + 1), name: path.slice(slash + 1) }
}

/** "Edited 3 files, ran 4 commands, updated the todo list" for any run of work. */
export function summarizeWork(items: SessionItem[]) {
  const calls = items.filter((item): item is ToolCall => item.kind === "toolCall")
  const files = new Set(items.flatMap((item) => (item.kind === "fileChange" ? [item.path] : [])))
  const words: string[] = []
  if (files.size) words.push(files.size === 1 ? `edited ${pathParts([...files][0]).name}` : `edited ${files.size} files`)
  if (calls.length) words.push(lowerCaseFirst(summarizeTools(calls)))
  if (items.some((item) => item.kind === "todoList") && words.length < 2) words.push("updated the todo list")
  if (!words.length && items.some((item) => item.kind === "thinking")) {
    const ms = items.reduce((sum, item) => sum + (item.endedAt ? item.endedAt - item.at : 0), 0)
    words.push(ms >= 1000 ? `thought for ${duration(ms)}` : "thought briefly")
  }
  if (!words.length) words.push("changed the permission mode")
  const sentence = words.join(", ")
  return sentence[0].toUpperCase() + sentence.slice(1)
}
const lowerCaseFirst = (value: string) => value[0].toLowerCase() + value.slice(1)
