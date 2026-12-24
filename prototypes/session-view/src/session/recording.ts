import { countLines, fromReplacement, fromStructuredPatch, newFile } from "./diff.ts"
import { parsePartialJson } from "./partial-json.ts"
import type {
  FileChange,
  HarnessRequest,
  Notice,
  Question,
  Session,
  SessionItem,
  Signal,
  Subagent,
  Todo,
  ToolCall,
  ToolKind,
  Turn,
  UserMessage,
} from "./types.ts"

/* eslint-disable @typescript-eslint/no-explicit-any -- the recording is read as is; its shapes are in the capture report. */
export type RecordedLine = { t: number } & Record<string, any>

const PROJECT_FOLDER = "/Users/dev/dm-bench/"
/** Made up: the recording has no rewind. The web research Turn and the Turn it started count as rewound. */
export const REWOUND_TURNS = [8, 9]

const TOOL_KINDS: Record<string, ToolKind> = {
  Bash: "command",
  Read: "read",
  Edit: "edit",
  Write: "edit",
  WebSearch: "web",
  WebFetch: "web",
  Grep: "search",
  Glob: "search",
  ToolSearch: "other",
  SendMessage: "other",
}
const SEARCH_COMMAND = /^\s*(cd [^&]+&&\s*)?(grep|rg|find|git grep|git ls-files)\b/

export function shortPath(path: string) {
  return path.startsWith(PROJECT_FOLDER) ? path.slice(PROJECT_FOLDER.length) : path.replace(/^\/Users\/dev\//, "~/")
}
export function insideProject(path: string) {
  return !path.startsWith("~") && !path.startsWith("/")
}

/** Turns recorded lines, one after the other, into Turns and Session Items. Both replay modes run through it. */
export class SessionBuilder {
  session: Session = {
    id: "recorded",
    title: "Tests for the scripts and a docs site",
    project: "dm-bench",
    epoch: Date.parse("2026-12-24T19:26:23.500Z"),
    turns: [],
    todos: [],
    model: "claude-sonnet-5-6",
    permissionMode: "default",
    contextTokens: 0,
    contextWindow: 1_000_000,
  }
  /** How many recorded messages of each type were read, and what became of them. */
  coverage = new Map<string, { shownAs: string; count: number }>()

  /** First line of the replaced text per edit, for the time before the Harness sends the real patch. */
  private firstLines: Record<string, number>
  constructor(firstLines: Record<string, number> = {}) {
    this.firstLines = firstLines
  }

  private place = new Map<string, { turn: number; parent?: string }>()
  private partial = new Map<string, string>()
  private openBlock: string | null = null
  private agentCallOfTask = new Map<string, string>()
  private costSoFar = 0
  private usageSoFar = { tokensIn: 0, tokensOut: 0, tokensCached: 0, modelCalls: 0 }
  private counter = 0
  private now = 0

  /** The Turn the recording is in. Turns of messages written in the prototype are passed over. */
  private get index() {
    return this.session.turns.findLastIndex((turn) => !turn.own)
  }
  private get turn(): Turn | undefined {
    return this.session.turns[this.index]
  }
  private recordedTurns = 0

  read(line: RecordedLine) {
    this.now = line.t
    if (line.userMessage) return this.note("userMessage", "user message", this.userMessage(line.userMessage))
    if (line.permissionRequest) return this.note("permissionRequest", "Harness Request", this.request(line.permissionRequest))
    if (line.permissionResponse) return this.note("permissionResponse", "answer of the Harness Request", this.answer(line.permissionResponse))
    if (line.control) return this.control(line.control)
    if (line.rebuiltChange) return this.rebuiltChange(line.rebuiltChange)
    this.message(line.msg)
  }

  /** Reads tool input that is still streaming. Called once per drawn frame, not once per delta. */
  settle() {
    for (const [id, text] of this.partial) {
      const input = parsePartialJson(text)
      if (input) this.applyInput(id, input)
    }
    this.partial.forEach((_, id) => this.closed.has(id) && this.partial.delete(id))
    this.session = { ...this.session }
  }
  private closed = new Set<string>()

  // ---- bookkeeping

  private note(type: string, shownAs: string, _done?: void) {
    const entry = this.coverage.get(type) ?? { shownAs, count: 0 }
    entry.count++
    this.coverage.set(type, entry)
  }

  private signal(type: string, shownAs: string, raw: unknown) {
    this.note(type, shownAs)
    const turn = this.turn
    if (!turn) return this.early.push({ type, shownAs, count: 1, first: raw })
    const signals: Signal[] = turn.signals.some((signal) => signal.type === type)
      ? turn.signals.map((signal) => (signal.type === type ? { ...signal, count: signal.count + 1 } : signal))
      : [...turn.signals, { type, shownAs, count: 1, first: raw }]
    this.patchTurn(this.index, { signals })
  }
  private early: Signal[] = []

  private patchTurn(index: number, patch: Partial<Turn>) {
    const turns = this.session.turns.slice()
    turns[index] = { ...turns[index], ...patch }
    this.session.turns = turns
  }

  private startTurn(startedBy: Turn["startedBy"]) {
    const number = this.session.turns.length + 1
    if (++this.recordedTurns === Math.max(...REWOUND_TURNS) + 1) {
      const recorded = this.session.turns.filter((turn) => !turn.own)
      for (const rewound of REWOUND_TURNS) this.patchTurn(this.session.turns.indexOf(recorded[rewound - 1]), { rewound: true })
    }
    this.usageSoFar = { tokensIn: 0, tokensOut: 0, tokensCached: 0, modelCalls: 0 }
    this.session.turns = [
      ...this.session.turns,
      { id: `turn-${number}`, number, startedAt: this.now, startedBy, status: "working", items: [], signals: this.early },
    ]
    this.early = []
  }

  private add(item: SessionItem, parent?: string) {
    const holder = parent ? this.find(parent) : undefined
    if (holder?.kind === "subagent") {
      this.place.set(item.id, { turn: this.place.get(holder.id)!.turn, parent: holder.id })
      this.patch(holder.id, { items: [...holder.items, item] })
      return
    }
    if (!this.turn) this.startTurn("background")
    const index = this.index
    this.place.set(item.id, { turn: index })
    this.patchTurn(index, { items: [...this.session.turns[index].items, item] })
  }

  private find(id: string): SessionItem | undefined {
    const place = this.place.get(id)
    if (!place) return
    const items = this.session.turns[place.turn].items
    if (!place.parent) return items.find((item) => item.id === id)
    const holder = items.find((item) => item.id === place.parent)
    return holder?.kind === "subagent" ? holder.items.find((item) => item.id === id) : undefined
  }

  private patch(id: string, patch: Partial<SessionItem>) {
    const place = this.place.get(id)
    if (!place) return
    const swap = (items: SessionItem[], target: string, change: (item: SessionItem) => SessionItem) => {
      const index = items.findLastIndex((item) => item.id === target)
      if (index < 0) return items
      const next = items.slice()
      next[index] = change(items[index])
      return next
    }
    const merge = (item: SessionItem) => ({ ...item, ...patch }) as SessionItem
    const items = this.session.turns[place.turn].items
    this.patchTurn(place.turn, {
      items: place.parent
        ? swap(items, place.parent, (holder) =>
            holder.kind === "subagent" ? { ...holder, items: swap(holder.items, id, merge) } : holder
          )
        : swap(items, id, merge),
    })
  }

  private newId(prefix: string) {
    return `${prefix}-${++this.counter}`
  }

  // ---- lines written by the recorder

  private userMessage(sent: any) {
    const text = typeof sent.message.content === "string" ? sent.message.content : sent.message.content[0].text
    const whileWorking = this.turn?.status === "working"
    if (!whileWorking) this.startTurn("user")
    this.add({ kind: "userMessage", id: sent.uuid, at: this.now, text, whileWorking, slashCommand: text.startsWith("/") })
  }

  /** A message written in the prototype: into the working Turn, or as a Turn of its own. */
  addOwnMessage(message: UserMessage, at: number) {
    if (this.turn?.status === "working") {
      this.now = at
      this.add({ ...message, at, whileWorking: true })
    } else this.session.turns = [...this.session.turns, ownTurn(message, at, this.session.turns.length + 1)]
  }

  private request(asked: any) {
    const kind = asked.toolName === "AskUserQuestion" ? "question" : asked.toolName === "ExitPlanMode" ? "planApproval" : "permission"
    const about: string = asked.toolUseID
    const parent = this.place.get(about)?.parent
    const holder = parent ? this.find(parent) : undefined
    const target = this.find(about)
    const input = asked.input ?? {}
    const hunks = target?.kind === "fileChange" ? target.hunks : undefined
    const suggestion = asked.suggestions?.[0]
    const always =
      suggestion?.type === "setMode"
        ? ["Allow all edits in this Session"]
        : suggestion?.rules
          ? [`Always allow ${suggestion.rules.length > 1 ? "these commands" : "this command"} here`]
          : []
    const request: HarnessRequest = {
      kind: "harnessRequest",
      id: `request-${about}`,
      at: this.now,
      request: kind,
      about,
      toolName: asked.toolName,
      tool: TOOL_KINDS[asked.toolName] ?? "other",
      title:
        kind === "question"
          ? input.questions.length === 1
            ? "Claude has a question"
            : `Claude has ${input.questions.length} questions`
          : kind === "planApproval"
            ? "Start working on this plan?"
            : permissionTitle(asked.toolName, input),
      detail: input.command ?? (input.file_path ? shortPath(input.file_path) : (input.query ?? input.url ?? "")),
      reason: asked.decisionReason ?? (asked.toolName === "Bash" ? input.description : undefined),
      hunks,
      questions: input.questions as Question[] | undefined,
      offered: kind === "planApproval" ? ["Approve plan", "Keep planning"] : kind === "question" ? [] : ["Allow", ...always, "Deny"],
      askedBy: holder?.kind === "subagent" ? holder.title : undefined,
      status: "pending",
    }
    this.add(request, parent)
    if (target?.kind === "toolCall" || target?.kind === "fileChange") this.patch(about, { status: "waiting" })
  }

  private answer(given: any) {
    const request = this.find(`request-${given.toolUseID}`)
    if (request?.kind !== "harnessRequest") return
    const allowed = given.result.behavior === "allow"
    this.patch(request.id, {
      status: "answered",
      endedAt: this.now,
      answer: {
        allowed,
        choice: allowed ? (request.request === "planApproval" ? "Approved" : "Allowed") : "Denied",
        message: given.result.message,
        answers: given.result.updatedInput?.answers,
      },
    })
    if (request.request === "planApproval") this.patch(request.about, { status: allowed ? "approved" : "rejected" })
    const target = this.find(request.about)
    if (target?.kind === "toolCall" || target?.kind === "fileChange") this.patch(request.about, { status: allowed ? "running" : "denied" })
  }

  /** Not from the Harness: `scripts/rebuild-shell-diffs.ts` added it to the recording. */
  private rebuiltChange({ after, path, hunks }: any) {
    this.add({
      kind: "fileChange", id: `rebuilt-${after}`, at: this.now, endedAt: this.now,
      path, change: "edited", hunks, ...countLines(hunks), status: "done", rebuilt: true,
    })
  }

  private control(control: any) {
    if (control.type === "interrupt") {
      this.interruptNotice()
      return this.note("control interrupt", "notice")
    }
    this.signal(`control ${control.type}`, "state of the Turn", control)
  }

  private interruptNotice() {
    this.add({ kind: "notice", notice: "interrupt", id: this.newId("notice"), at: this.now, text: "You stopped this Turn" })
  }

  /** The stop button. The Turn ends as the interrupted one in the recording does; whatever was still running stops with it. */
  stop(at: number) {
    this.now = at
    this.partial.clear()
    const index = this.index
    const { status, startedAt } = this.session.turns[index]
    if (status === "working") {
      this.interruptNotice()
      this.add({ kind: "usage", id: this.newId("usage"), at, durationMs: at - startedAt, ...this.usageSoFar })
      this.patchTurn(index, { status: "interrupted", endedAt: at })
    }
    this.session.turns = this.session.turns.map((turn) => {
      const items = withNothingRunning(turn.items, at)
      return items === turn.items ? turn : { ...turn, items }
    })
  }

  // ---- messages of the Harness

  private message(msg: any) {
    switch (msg.type) {
      case "stream_event":
        return this.stream(msg.event)
      case "assistant":
        return this.assistant(msg)
      case "user":
        return this.user(msg)
      case "result":
        return this.note("result", "usage of the Turn", this.result(msg))
      case "system":
        return this.system(msg)
      case "rate_limit_event":
        this.session.weeklyLimitUsed = msg.rate_limit_info.unifiedWindows?.seven_day?.utilization
        return this.signal("rate_limit_event", "weekly limit in the message box", msg)
      case "command_lifecycle":
        return this.signal("command_lifecycle", "state of the user message", msg)
      case "tool_progress":
        return this.signal("tool_progress", "running time of the tool call", msg)
      default:
        this.add({ kind: "unknown", id: this.newId("unknown"), at: this.now, type: msg.type, raw: msg })
        return this.note(msg.type, "unknown row")
    }
  }

  private stream(event: any) {
    this.note(`stream_event ${event.type}`, "text, thinking and tool input as they stream")
    if (event.type === "content_block_start") {
      const block = event.content_block
      if (block.type === "text") {
        this.openBlock = this.newId("text")
        this.add({ kind: "assistantText", id: this.openBlock, at: this.now, text: "", streaming: true })
      } else if (block.type === "thinking") {
        this.openBlock = this.newId("thinking")
        this.add({ kind: "thinking", id: this.openBlock, at: this.now, text: "", streaming: true })
      } else if (block.type === "tool_use") {
        this.openBlock = block.id
        this.toolCall(block.id, block.name, {}, undefined, false)
      }
    }
    if (event.type === "content_block_delta" && this.openBlock) {
      const { delta } = event
      const id = this.openBlock
      if (delta.type === "input_json_delta") this.partial.set(id, (this.partial.get(id) ?? "") + delta.partial_json)
      const item = this.find(id)
      if (delta.type === "text_delta" && item?.kind === "assistantText") this.patch(id, { text: item.text + delta.text })
      if (delta.type === "thinking_delta" && item?.kind === "thinking") this.patch(id, { text: item.text + delta.thinking })
    }
    if (event.type === "content_block_stop") this.openBlock = null
    if (event.type === "message_delta" && event.usage) {
      const soFar = this.usageSoFar
      this.usageSoFar = {
        tokensIn: soFar.tokensIn + event.usage.input_tokens + event.usage.cache_creation_input_tokens,
        tokensOut: soFar.tokensOut + event.usage.output_tokens,
        tokensCached: soFar.tokensCached + event.usage.cache_read_input_tokens,
        modelCalls: soFar.modelCalls + 1,
      }
    }
  }

  private assistant(msg: any) {
    this.note("assistant", "text, thinking, tool calls")
    const parent: string | undefined = msg.parent_tool_use_id ?? undefined
    const block = msg.message.content[0]
    const usage = msg.message.usage
    if (!parent && usage) {
      this.session.contextTokens =
        usage.input_tokens + usage.cache_read_input_tokens + usage.cache_creation_input_tokens || this.session.contextTokens
    }
    if (block.type === "tool_use") {
      if (parent) this.toolCall(block.id, block.name, block.input, parent, true)
      else {
        this.partial.delete(block.id)
        if (!this.place.has(block.id)) this.toolCall(block.id, block.name, block.input, undefined, true)
        this.applyInput(block.id, block.input)
        this.begin(block.id, block.name, block.input)
      }
      return
    }
    const text = block.type === "thinking" ? block.thinking : block.text
    if (!parent && this.openBlock) this.patch(this.openBlock, { text, streaming: false, endedAt: this.now })
    else if (block.type === "thinking") this.add({ kind: "thinking", id: this.newId("thinking"), at: this.now, endedAt: this.now, text }, parent)
    else this.add({ kind: "assistantText", id: this.newId("text"), at: this.now, endedAt: this.now, text }, parent)
  }

  private toolCall(id: string, name: string, input: any, parent: string | undefined, complete: boolean) {
    const at = this.now
    if (name === "TaskCreate" || name === "TaskUpdate") {
      const last = this.turn?.items.at(-1)
      if (last?.kind === "todoList") this.place.set(id, this.place.get(last.id)!)
      else this.add({ kind: "todoList", id: this.newId("todos"), at, todos: this.session.todos, changed: "Updating the todo list" })
      this.todoItemOf.set(id, last?.kind === "todoList" ? last.id : this.turn!.items.at(-1)!.id)
      return
    }
    if (name === "Agent") {
      this.add({ kind: "subagent", task: "subagent", id, at, title: "Starting a subagent", agentType: "", status: "preparing", items: [] }, parent)
    } else if (name === "ExitPlanMode") {
      this.add({ kind: "proposedPlan", id, at, text: input.plan ?? "", status: "proposed" }, parent)
    } else if (name === "Edit" || name === "Write") {
      this.add(
        { kind: "fileChange", id, at, path: "", change: name === "Write" ? "created" : "edited", hunks: [], added: 0, removed: 0, status: "preparing" },
        parent
      )
    } else if (name !== "AskUserQuestion") {
      this.add({ kind: "toolCall", id, at, name, tool: TOOL_KINDS[name] ?? "other", input, status: "preparing" }, parent)
    }
    if (complete) {
      this.applyInput(id, input)
      this.begin(id, name, input)
    }
  }
  private todoItemOf = new Map<string, string>()

  /** The call is complete and handed to the Harness. */
  private begin(id: string, name: string, input: any) {
    if (name === "TaskCreate" || name === "TaskUpdate") return this.todos(id, name, input)
    const item = this.find(id)
    if (item?.kind === "toolCall" || item?.kind === "fileChange") this.patch(id, { status: "running" })
    if (item?.kind === "subagent") this.patch(id, { status: "running" })
  }

  private applyInput(id: string, input: any) {
    const item = this.find(id)
    if (item?.kind === "toolCall") {
      const tool = item.name === "Bash" && SEARCH_COMMAND.test(input.command ?? "") ? "search" : item.tool
      this.patch(id, { input, tool })
    } else if (item?.kind === "subagent") {
      this.patch(id, { title: input.description ?? item.title, agentType: input.subagent_type ?? "", prompt: input.prompt })
    } else if (item?.kind === "proposedPlan" && input.plan) {
      this.patch(id, { text: input.plan })
    } else if (item?.kind === "fileChange") {
      const hunks =
        item.change === "created" ? newFile(input.content ?? "") : fromReplacement(input.old_string ?? "", input.new_string ?? "", this.firstLines[id])
      this.patch(id, { path: input.file_path ? shortPath(input.file_path) : item.path, hunks, ...countLines(hunks) } as Partial<FileChange>)
    }
  }

  private todos(callId: string, name: string, input: any) {
    let todos = this.session.todos
    let changed = ""
    if (name === "TaskCreate") {
      if (todos.length && todos.every((todo) => todo.status === "completed")) todos = []
      todos = [...todos, { key: callId, text: input.subject, status: "pending" }]
      changed = `Added "${input.subject}"`
    } else {
      const target = todos.find((todo) => todo.id === input.taskId)
      const status = (input.status ?? target?.status) as Todo["status"]
      const text = input.subject ?? target?.text
      todos = todos.map((todo) => (todo === target ? { ...todo, status, text } : todo))
      changed = status === "completed" ? `Finished "${text}"` : status === "in_progress" ? `Started "${text}"` : `Changed "${text}"`
    }
    this.session.todos = todos
    this.patch(this.todoItemOf.get(callId)!, { todos, changed, endedAt: this.now })
  }

  private user(msg: any) {
    const { content } = msg.message
    if (typeof content === "string") {
      const compaction = this.turn?.items.findLast((item): item is Notice => item.kind === "notice" && item.notice === "compaction")
      if (compaction) this.patch(compaction.id, { detail: [compaction.detail, content].filter(Boolean).join("\n\n") })
      return this.note("user (text)", "detail of the compaction notice")
    }
    const block = content[0]
    if (block.type === "text") return this.signal("user (text)", "interrupt notice", msg)
    this.note("user (tool result)", "output of the tool call")
    const id: string = block.tool_use_id
    const output = typeof block.content === "string" ? block.content : (block.content ?? []).map((part: any) => part.text ?? `Loaded ${part.tool_name}`).join("\n")
    const result = msg.tool_use_result
    const todoItem = this.todoItemOf.get(id)
    if (todoItem) {
      if (result?.task) {
        this.session.todos = this.session.todos.map((todo) => (todo.key === id ? { ...todo, id: result.task.id } : todo))
        this.patch(todoItem, { todos: this.session.todos })
      }
      return
    }
    const item = this.find(id)
    if (item?.kind === "toolCall") {
      const status = item.status === "denied" ? "denied" : block.is_error ? "failed" : "done"
      const exit = /^Exit code (\d+)\n?/.exec(output)
      this.patch(id, { output: exit ? output.slice(exit[0].length) : output, exitCode: exit ? Number(exit[1]) : undefined, status, endedAt: this.now })
    } else if (item?.kind === "fileChange") {
      const hunks = result?.structuredPatch?.length ? fromStructuredPatch(result.structuredPatch) : item.hunks
      this.patch(id, { hunks, ...countLines(hunks), output, status: block.is_error ? "failed" : "done", endedAt: this.now } as Partial<FileChange>)
    } else if (item?.kind === "subagent" && block.is_error) {
      this.patch(id, { status: "failed", report: output })
    }
  }

  private system(msg: any) {
    const type = `system ${msg.subtype}`
    switch (msg.subtype) {
      case "init":
        if (this.turn?.status !== "working") this.startTurn("background")
        this.session.model = msg.model
        this.session.permissionMode = msg.permissionMode
        return this.signal(type, "model and permission mode in the message box", msg)
      case "status": {
        if (msg.permissionMode && msg.permissionMode !== this.session.permissionMode) {
          this.session.permissionMode = msg.permissionMode
          this.add({ kind: "notice", notice: "permissionMode", id: this.newId("notice"), at: this.now, text: `Permission mode is now ${permissionModeName(msg.permissionMode)}` })
        }
        const compacting = this.turn?.items.find((item) => item.kind === "notice" && item.notice === "compaction")
        if (msg.status === "compacting" && !compacting) {
          this.add({ kind: "notice", notice: "compaction", id: this.newId("notice"), at: this.now, text: "Compacting the context", running: true })
        }
        return this.signal(type, "working state and permission mode", msg)
      }
      case "compact_boundary": {
        const compacting = this.turn?.items.findLast((item) => item.kind === "notice" && item.notice === "compaction")
        const { pre_tokens, post_tokens } = msg.compact_metadata
        this.session.contextTokens = post_tokens
        if (compacting) {
          this.patch(compacting.id, { running: false, endedAt: this.now, text: `Context compacted, ${tokens(pre_tokens)} → ${tokens(post_tokens)} tokens` })
        }
        return this.note(type, "compaction notice")
      }
      case "thinking_tokens": {
        if (this.openBlock && this.find(this.openBlock)?.kind === "thinking") this.patch(this.openBlock, { tokens: msg.estimated_tokens })
        return this.signal(type, "token count while thinking", msg)
      }
      case "session_state_changed":
        return this.signal(type, "working state", msg)
      case "background_tasks_changed":
        return this.signal(type, "running subagents", msg)
      case "task_started": {
        const known = this.agentCallOfTask.get(msg.task_id)
        const subagent = this.find(known ?? msg.tool_use_id)
        if (subagent?.kind === "subagent") {
          this.agentCallOfTask.set(msg.task_id, subagent.id)
          this.patch(subagent.id, { status: "running", endedAt: undefined })
        }
        return this.signal(type, "running state of the subagent or command", msg)
      }
      case "task_progress": {
        const id = this.agentCallOfTask.get(msg.task_id)
        if (id) this.patch(id, { activity: msg.description, tokens: msg.usage.total_tokens, toolUses: msg.usage.tool_uses } as Partial<Subagent>)
        return this.signal(type, "progress line of the subagent", msg)
      }
      case "task_updated":
        return this.signal(type, "state of the subagent", msg)
      case "task_notification": {
        const id = this.agentCallOfTask.get(msg.task_id)
        if (id) {
          this.patch(id, { status: msg.status === "completed" ? "done" : "failed", endedAt: this.now, report: msg.summary, activity: undefined } as Partial<Subagent>)
        }
        return this.signal(type, "report of the subagent", msg)
      }
      default:
        this.add({ kind: "unknown", id: this.newId("unknown"), at: this.now, type, raw: msg })
        return this.note(type, "unknown row")
    }
  }

  private result(msg: any) {
    const index = this.index
    const usage = msg.usage ?? {}
    this.add({
      kind: "usage",
      id: this.newId("usage"),
      at: this.now,
      durationMs: msg.duration_ms || this.now - this.session.turns[index].startedAt,
      tokensIn: (usage.input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0),
      tokensOut: usage.output_tokens ?? 0,
      tokensCached: usage.cache_read_input_tokens ?? 0,
      costUsd: msg.total_cost_usd - this.costSoFar,
      modelCalls: msg.num_turns ?? 0,
    })
    this.costSoFar = msg.total_cost_usd
    this.patchTurn(index, { status: msg.is_error ? "interrupted" : "finished", endedAt: this.now })
    // Whatever was still open when the Turn was cut off is over now.
    for (const item of this.session.turns[index].items) {
      if ((item.kind === "assistantText" || item.kind === "thinking") && item.streaming) this.patch(item.id, { streaming: false })
      if (item.kind === "toolCall" && item.status === "preparing") this.patch(item.id, { status: "failed" } as Partial<ToolCall>)
    }
  }
}

/** A Turn that only holds what the user wrote. No answer is made up. */
export function ownTurn(message: UserMessage, at: number, number: number): Turn {
  return { id: `turn-${message.id}`, number, own: true, startedAt: at, endedAt: at, startedBy: "user", status: "finished", items: [{ ...message, at }], signals: [] }
}

/** A request nobody answered goes away; what it asked about shows as stopped. */
function withNothingRunning(items: SessionItem[], at: number): SessionItem[] {
  const next = items
    .filter((item) => !(item.kind === "harnessRequest" && item.status === "pending"))
    .map((item): SessionItem => {
      if ((item.kind === "assistantText" || item.kind === "thinking") && item.streaming) return { ...item, streaming: false, endedAt: at }
      if (item.kind === "notice" && item.running) return { ...item, running: false }
      const unfinished = "status" in item && ["preparing", "waiting", "running"].includes(item.status)
      if ((item.kind === "toolCall" || item.kind === "fileChange") && unfinished) return { ...item, status: "stopped", endedAt: at }
      if (item.kind === "subagent" && unfinished) {
        return { ...item, status: "stopped", endedAt: at, activity: undefined, items: withNothingRunning(item.items, at) }
      }
      return item
    })
  return next.length === items.length && next.every((item, index) => item === items[index]) ? items : next
}

function permissionTitle(toolName: string, input: any) {
  if (toolName === "Bash") return "Run this command?"
  if (toolName === "Write") return `Create ${shortPath(input.file_path)}?`
  if (toolName === "Edit") return `Edit ${shortPath(input.file_path)}?`
  if (toolName === "WebSearch") return "Search the web?"
  if (toolName === "WebFetch") return "Open this page?"
  return `Use ${toolName}?`
}

export function permissionModeName(mode: string) {
  return { default: "Ask first", acceptEdits: "Accept edits", plan: "Plan only", bypassPermissions: "Allow everything" }[mode] ?? mode
}

export function tokens(count: number) {
  if (count < 1000) return String(count)
  if (count < 1_000_000) return `${(count / 1000).toFixed(count < 10_000 ? 1 : 0)}k`
  return `${(count / 1_000_000).toFixed(1)}M`
}
