import { useEffect, useState, useSyncExternalStore } from "react"

import { getSettings, onSettings, type Settings } from "../prototype/settings.ts"
import { everyKind } from "./made-up.ts"
import { SessionBuilder, type RecordedLine } from "./recording.ts"
import type { Session, Turn } from "./types.ts"

/** New text is drawn at most this often. The recording delivers deltas in bursts, often many within a millisecond. */
const DRAW_EVERY_MS = 50

type ReplayState = {
  session: Session | null
  /** The Turns of the recording a live replay can start from. */
  starts: { number: number; label: string }[]
  live: boolean
  paused: boolean
}

let state: ReplayState = { session: null, starts: [], live: false, paused: false }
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
let fourCopies: Turn[] = []

/** The Session five times over: the live one, if any, comes last. */
function withLength(session: Session, length: Settings["length"]): Session {
  return length === 5 ? { ...session, turns: [...fourCopies, ...session.turns] } : session
}

export async function loadRecording() {
  finished = (await (await fetch("/recording/finished.json")).json()) as Session
  fourCopies = copies(finished, 4)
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
  if (settings.session === "made-up") {
    cancelAnimationFrame(frame)
    return publish({ session: everyKind, live: false, paused: false })
  }
  if (settings.mode === "finished") {
    cancelAnimationFrame(frame)
    return publish({ session: withLength(finished, settings.length), live: false, paused: false })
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
