// The shapes every variant draws from. Words follow GLOSSARY.md: a Session holds Turns, a Turn holds Session Items.

export type DiffLine = { sign: " " | "+" | "-"; text: string }
export type Hunk = { oldStart: number; newStart: number; lines: DiffLine[] }

export type ToolKind = "read" | "edit" | "command" | "search" | "web" | "other"
export type WorkStatus = "preparing" | "waiting" | "running" | "done" | "failed" | "denied" | "stopped"
export type Todo = { key: string; id?: string; text: string; status: "pending" | "in_progress" | "completed" }

type Base = { id: string; at: number; endedAt?: number }

export type UserMessage = Base & {
  kind: "userMessage"
  text: string
  /** Sent while the Turn was already working. */
  whileWorking?: boolean
  /** Written in the prototype. No Harness got it. */
  notSent?: boolean
  slashCommand?: boolean
  images?: { src: string; alt: string }[]
}
export type AssistantText = Base & { kind: "assistantText"; text: string; streaming?: boolean }
export type Thinking = Base & { kind: "thinking"; text: string; streaming?: boolean; tokens?: number }
export type ToolCall = Base & {
  kind: "toolCall"
  tool: ToolKind
  name: string
  input: Record<string, unknown>
  output?: string
  status: WorkStatus
  exitCode?: number
}
export type FileChange = Base & {
  kind: "fileChange"
  path: string
  change: "created" | "edited"
  hunks: Hunk[]
  added: number
  removed: number
  status: WorkStatus
  output?: string
  /** The Harness sent no diff for this change; it was built from the folder. */
  rebuilt?: boolean
}
export type Question = {
  question: string
  header: string
  multiSelect: boolean
  options: { label: string; description?: string }[]
}
export type HarnessRequest = Base & {
  kind: "harnessRequest"
  request: "permission" | "question" | "planApproval"
  /** The Session Item the Harness wants to go on with. */
  about: string
  toolName: string
  tool: ToolKind
  title: string
  detail: string
  reason?: string
  hunks?: Hunk[]
  questions?: Question[]
  /** The answers offered. For a question they sit on each Question instead. */
  offered: string[]
  askedBy?: string
  status: "pending" | "answered"
  answer?: { choice: string; allowed: boolean; message?: string; answers?: Record<string, string> }
}
export type TodoList = Base & { kind: "todoList"; todos: Todo[]; changed: string }
export type ProposedPlan = Base & { kind: "proposedPlan"; text: string; status: "proposed" | "approved" | "rejected" }
export type Subagent = Base & {
  kind: "subagent"
  task: "subagent" | "backgroundCommand"
  title: string
  agentType: string
  prompt?: string
  status: WorkStatus
  activity?: string
  tokens?: number
  toolUses?: number
  items: SessionItem[]
  report?: string
}
export type Notice = Base & {
  kind: "notice"
  notice: "error" | "retry" | "compaction" | "interrupt" | "usageLimit" | "permissionMode"
  text: string
  detail?: string
  running?: boolean
}
export type Usage = Base & {
  kind: "usage"
  durationMs: number
  tokensIn: number
  tokensOut: number
  tokensCached: number
  /** Only the Harness knows it. A Turn stopped in the prototype has none. */
  costUsd?: number
  modelCalls: number
}
export type Unknown = Base & { kind: "unknown"; type: string; raw: unknown }
export type SuggestedMessage = Base & { kind: "suggestedMessage"; text: string }

export type SessionItem =
  | UserMessage
  | AssistantText
  | Thinking
  | ToolCall
  | FileChange
  | HarnessRequest
  | TodoList
  | ProposedPlan
  | Subagent
  | Notice
  | Usage
  | Unknown
  | SuggestedMessage

/** Messages that change the state of a Turn (working, thinking tokens, permission mode) and draw no Session Item of their own. */
export type Signal = { type: string; shownAs: string; count: number; first: unknown }

export type Turn = {
  id: string
  number: number
  startedAt: number
  endedAt?: number
  /** A Turn can start without the user, when background work reports back. */
  startedBy: "user" | "background"
  status: "working" | "finished" | "interrupted"
  items: SessionItem[]
  signals: Signal[]
  rewound?: boolean
  /** Made by a message written in the prototype; nothing in the recording belongs to it. */
  own?: boolean
}

export type Session = {
  id: string
  /** An empty Session made with New Session, or one of the sidebar entries that have no content. */
  made?: "new" | "sidebarOnly"
  title: string
  project: string
  /** Wall clock of t = 0. */
  epoch: number
  turns: Turn[]
  todos: Todo[]
  model: string
  permissionMode: string
  contextTokens: number
  contextWindow: number
  weeklyLimitUsed?: number
}

export type SessionState = "working" | "waiting" | "unread" | "finished"
