import { useEffect, useMemo, useState, useSyncExternalStore } from "react"

import { getSettings, onSettings, setSettings, type Settings } from "../prototype/settings.ts"
import { everyKind, sidebarProjects, type SidebarProject } from "./made-up.ts"
import { ownTurn, SessionBuilder, type RecordedLine } from "./recording.ts"
import type { Session, Turn, UserMessage } from "./types.ts"

/** New text is drawn at most this often. The recording delivers deltas in bursts, often many within a millisecond. */
const DRAW_EVERY_MS = 50

type ReplayState = {
  session: Session | null
  /** The Turns of the recording a live replay can start from. */
  starts: { number: number; label: string }[]
  live: boolean
  paused: boolean
  /** Sessions made with New Session, newest first. */
  newSessions: NewSession[]
}
type NewSession = { id: string; project: string; title: string }

let state: ReplayState = { session: null, starts: [], live: false, paused: false, newSessions: [] }
let lines: RecordedLine[] = []
let firstLines: Record<string, number> = {}
let finished: Session | null = null
let startLines: number[] = []
let builder = new SessionBuilder()
let cursor = 0
let now = 0
let frame = 0
const listeners = new Set<() => void>()

function publish(patch: Partial<ReplayState>) {
  state = { ...state, ...patch }
  listeners.forEach((listener) => listener())
}

function copies(session: Session, count: number): Turn[] {
  return Array.from({ length: count }, (_, copy) => session.turns.map((turn) => ({ ...turn, id: `copy${copy}-${turn.id}` }))).flat()
}
const fourCopies = new Map<string, Turn[]>()

/** The Session five times over: the live one, if any, comes last. */
function withLength(session: Session, length: Settings["length"]): Session {
  return length === 5 ? { ...session, turns: [...(fourCopies.get(session.id) ?? []), ...session.turns] } : session
}

/** The Turns of messages written in the prototype, per Session. A live replay keeps its own in the builder. */
const ownTurns = new Map<string, Turn[]>()
let ownMessages = 0

/** Every Session but the live replay: the finished recording, the made-up one, a new one, and those only in the sidebar. */
function storedSession({ session: id, length }: Settings): Session {
  const own = ownTurns.get(id) ?? []
  if (id !== "recorded" && id !== "made-up") return { ...emptySession(id), turns: own }
  const { turns, ...session } = withLength(id === "recorded" ? finished! : everyKind, length)
  if (!own.length) return { ...session, turns }
  // The suggestion for the next message is over once there is one.
  const answered = turns.map((turn) =>
    turn.items.some((item) => item.kind === "suggestedMessage") ? { ...turn, items: turn.items.filter((item) => item.kind !== "suggestedMessage") } : turn
  )
  return { ...session, turns: [...answered, ...own] }
}

function emptySession(id: string): Session {
  const known = state.newSessions.find((entry) => entry.id === id)
  const holder = sidebarProjects.find((project) => project.sessions.some((entry) => entry.id === id))
  return {
    id,
    made: known ? "new" : "sidebarOnly",
    title: known?.title ?? holder?.sessions.find((entry) => entry.id === id)?.title ?? "Made-up Session",
    project: known?.project ?? holder?.name ?? sidebarProjects[0].name,
    epoch: 0,
    turns: [],
    todos: [],
    model: "claude-sonnet-5-6",
    permissionMode: "default",
    contextTokens: 0,
    contextWindow: 1_000_000,
  }
}

const NEW_SESSION = /^new-(\d+)-(.+)$/

/** Opens an empty Session in the Project, the one already there if nothing was written in it yet. */
export function openNewSession(project: string) {
  const unused = state.newSessions.find((entry) => entry.project === project && !ownTurns.has(entry.id))
  const next = 1 + Math.max(0, ...state.newSessions.map((entry) => Number(NEW_SESSION.exec(entry.id)?.[1])))
  setSettings({ session: unused?.id ?? `new-${next}-${project}` })
}

/** The sidebar, with the Sessions made in the prototype at the top of their Project. */
export function useSidebarProjects(): SidebarProject[] {
  const { newSessions } = useReplay()
  return useMemo(
    () =>
      sidebarProjects.map((project) => ({
        ...project,
        sessions: [
          ...newSessions
            .filter((entry) => entry.project === project.name)
            .map((entry) => ({ id: entry.id, title: entry.title, state: "finished" as const, harness: "Claude Code" as const, age: "now" })),
          ...project.sessions,
        ],
      })),
    [newSessions]
  )
}

export function sendMessage(text: string, images: NonNullable<UserMessage["images"]>) {
  const settings = getSettings()
  const message: UserMessage = { kind: "userMessage", id: `own-${++ownMessages}`, at: 0, text, images, notSent: true, slashCommand: text.startsWith("/") }
  if (isLive(settings)) {
    builder.addOwnMessage(message, now)
    return draw()
  }
  const { epoch, turns } = state.session!
  ownTurns.set(settings.session, [...(ownTurns.get(settings.session) ?? []), ownTurn(message, Date.now() - epoch, turns.length + 1)])
  publish({ newSessions: state.newSessions.map((entry) => (entry.id === settings.session && !turns.length ? { ...entry, title: titleFrom(message) } : entry)) })
  publish({ session: storedSession(settings) })
}
const titleFrom = ({ text }: UserMessage) => (text ? text.split("\n")[0].slice(0, 60) : "An image")

export async function loadRecording() {
  finished = (await (await fetch("/recording/finished.json")).json()) as Session
  for (const session of [finished, everyKind]) fourCopies.set(session.id, copies(session, 4))
  const starts = finished.turns.map((turn) => {
    const opening = turn.items.find((item) => item.kind === "userMessage")
    return { number: turn.number, label: opening?.kind === "userMessage" ? opening.text : "Starts on its own when a subagent reports" }
  })
  publish({ starts })
  apply(getSettings(), null)
  onSettings(apply)
}

/** The lines are only fetched once someone starts the live replay. */
let loadingLines: Promise<void> | undefined
async function loadLines() {
  const live = (await (await fetch("/recording/live.json")).json()) as { firstLines: typeof firstLines; lines: RecordedLine[] }
  const full = new SessionBuilder(live.firstLines)
  let turns = 0
  live.lines.forEach((line, index) => {
    full.read(line)
    if (full.session.turns.length > turns) {
      turns = full.session.turns.length
      startLines.push(index)
    }
  })
  firstLines = live.firstLines
  lines = live.lines
}
const isLive = (settings: Settings) => settings.session === "recorded" && settings.mode === "live"

function apply(settings: Settings, before: Settings | null) {
  if (!finished) return
  if (!isLive(settings)) {
    cancelAnimationFrame(frame)
    const project = NEW_SESSION.exec(settings.session)?.[2]
    if (project && !state.newSessions.some((entry) => entry.id === settings.session)) {
      publish({ newSessions: [{ id: settings.session, project, title: "New Session" }, ...state.newSessions] })
    }
    return publish({ session: storedSession(settings), live: false, paused: false })
  }
  if (!lines.length) {
    publish({ session: null, live: false })
    loadingLines ??= loadLines()
    return void loadingLines.then(() => isLive(getSettings()) && startLive())
  }
  const sameReplay = before?.mode === "live" && before.session === "recorded" && before.turn === settings.turn
  if (!sameReplay) return startLive()
  draw()
}

export function startLive() {
  cancelAnimationFrame(frame)
  builder = new SessionBuilder(firstLines)
  const first = startLines[Math.min(getSettings().turn, startLines.length) - 1]
  for (cursor = 0; cursor < first; cursor++) builder.read(lines[cursor])
  now = lines[first].t
  draw()
  publish({ live: true, paused: false })
  run()
}

function draw() {
  builder.settle()
  publish({ session: withLength(builder.session, getSettings().length) })
}

function run() {
  cancelAnimationFrame(frame)
  let last = performance.now()
  let drawn = 0
  let changed = false
  const step = (time: number) => {
    // A frame that comes late, for example after the tab was hidden, does not make the replay jump.
    now += Math.min(250, Math.max(0, time - last)) * getSettings().speed
    last = time
    while (cursor < lines.length && lines[cursor].t <= now) {
      builder.read(lines[cursor++])
      changed = true
    }
    if (changed && time - drawn >= DRAW_EVERY_MS) {
      draw()
      drawn = time
      changed = false
    }
    if (cursor >= lines.length) {
      draw()
      return publish({ live: false })
    }
    frame = requestAnimationFrame(step)
  }
  frame = requestAnimationFrame(step)
}

export function setPaused(paused: boolean) {
  if (paused) cancelAnimationFrame(frame)
  else run()
  publish({ paused })
}

/** Ends the running Turn and the replay with it. */
export function stopTurn() {
  if (!state.live) return
  cancelAnimationFrame(frame)
  builder.stop(now)
  draw()
  publish({ live: false, paused: false })
}

/** Runs the replay forward to the next Harness Request and holds there. */
export function holdAtNextRequest(which?: "permission" | "question" | "planApproval") {
  if (!state.live) return
  while (cursor < lines.length) {
    const line = lines[cursor++]
    builder.read(line)
    now = line.t
    if (!line.permissionRequest) continue
    const tool: string = line.permissionRequest.toolName
    const kind = tool === "AskUserQuestion" ? "question" : tool === "ExitPlanMode" ? "planApproval" : "permission"
    if (!which || which === kind) break
  }
  cancelAnimationFrame(frame)
  draw()
  publish({ paused: true })
}

/** Any answer button plays the answer that was recorded. */
export function playRecordedAnswer(about: string) {
  const answer = lines.findIndex((line, index) => index >= cursor && line.permissionResponse?.toolUseID === about)
  if (answer < 0) return
  while (cursor <= answer) builder.read(lines[cursor++])
  now = lines[answer].t
  draw()
  publish({ paused: false })
  run()
}

export function useReplay() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => state
  )
}

/** The time in the replay, ticking once per second while it runs. */
export function useNow(active: boolean) {
  const [value, setValue] = useState(now)
  useEffect(() => {
    if (!active) return
    setValue(now)
    const timer = setInterval(() => setValue(now), 250)
    return () => clearInterval(timer)
  }, [active])
  return value
}

declare global {
  interface Window {
    replay: { holdAtNextRequest: typeof holdAtNextRequest; setPaused: typeof setPaused; now: () => number }
  }
}
window.replay = { holdAtNextRequest, setPaused, now: () => now }
