import type { Session, SessionState } from "./types.ts"

const screenshot = `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="360" height="640" viewBox="0 0 360 640" font-family="sans-serif">
<rect width="360" height="640" fill="#f4f1ea"/><rect width="360" height="72" fill="#1f3b4d"/><text x="20" y="46" fill="#fff" font-size="20" font-weight="600">Weather station</text>
<rect x="20" y="96" width="320" height="150" rx="14" fill="#fff"/><text x="40" y="136" font-size="15" fill="#667">Outside</text><text x="40" y="206" font-size="60" font-weight="700" fill="#1f3b4d">-3.4°</text>
<rect x="20" y="266" width="470" height="150" rx="14" fill="#fff"/><text x="40" y="306" font-size="15" fill="#667">Last 24 hours</text>
<polyline points="40,380 80,360 120,372 160,340 200,350 240,322 280,344 320,330 360,350" fill="none" stroke="#d9622b" stroke-width="4"/>
<rect x="20" y="436" width="320" height="90" rx="14" fill="#fff"/><text x="40" y="488" font-size="17" fill="#1f3b4d">Humidity 81 %</text>
<circle cx="338" cy="340" r="30" fill="none" stroke="#e02424" stroke-width="5"/></svg>`)}`

const s = 1000

/** Hand-written. It shows once each kind of Session Item that the recording lacks. */
export const everyKind: Session = {
  id: "made-up",
  title: "Every kind of Session Item (made up)",
  project: "weather-station",
  epoch: Date.parse("2026-12-24T17:02:00Z"),
  model: "claude-sonnet-5-6",
  permissionMode: "acceptEdits",
  contextTokens: 61_400,
  contextWindow: 1_000_000,
  weeklyLimitUsed: 0.97,
  todos: [],
  turns: [
    {
      id: "made-up-1",
      number: 1,
      startedAt: 0,
      endedAt: 96 * s,
      startedBy: "user",
      status: "finished",
      signals: [],
      items: [
        {
          kind: "userMessage",
          id: "m1",
          at: 0,
          text: "The chart card runs off the right edge on my phone, see the red circle. Can you fix it?",
          images: [{ src: screenshot, alt: "Phone screenshot: the 24 hour chart is cut off at the right edge" }],
        },
        { kind: "thinking", id: "m2", at: 2 * s, endedAt: 7 * s, text: "The card in the screenshot is wider than the screen while its neighbours are not, so it probably has a fixed width." },
        { kind: "notice", notice: "retry", id: "m3", at: 9 * s, endedAt: 24 * s, text: "The service was overloaded. Claude Code tried again 3 times and went on after 15s", detail: "API Error 529: overloaded_error\nattempt 1 of 10, waited 2s\nattempt 2 of 10, waited 4s\nattempt 3 of 10, waited 9s" },
        { kind: "toolCall", id: "m4", at: 26 * s, endedAt: 27 * s, name: "Bash", tool: "search", status: "done", input: { command: "grep -rn 'width' src/cards", description: "Find fixed widths in the cards" }, output: "src/cards/chart.css:4:  width: 470px;\nsrc/cards/today.css:3:  width: 100%;" },
        { kind: "fileChange", id: "m5", at: 31 * s, endedAt: 32 * s, path: "src/cards/chart.css", change: "edited", added: 2, removed: 1, status: "done", hunks: [{ oldStart: 2, newStart: 2, lines: [{ sign: " ", text: ".chart-card {" }, { sign: " ", text: "  border-radius: 14px;" }, { sign: "-", text: "  width: 470px;" }, { sign: "+", text: "  width: 100%;" }, { sign: "+", text: "  overflow: hidden;" }, { sign: " ", text: "}" }] }] },
        { kind: "subagent", id: "m6", task: "backgroundCommand", at: 40 * s, endedAt: 88 * s, title: "Serve the page for the phone", agentType: "command", status: "done", prompt: "npm run dev -- --host", items: [], report: "ready in 412 ms\n➜  Local:   http://localhost:5173/\n➜  Network: http://192.168.1.20:5173/\nstopped after 48s" },
        { kind: "unknown", id: "m7", at: 60 * s, type: "system/weather_forecast", raw: { type: "system", subtype: "weather_forecast", note: "A message type DM Bench does not know yet", payload: { sky: "snow", confidence: 0.8 } } },
        { kind: "assistantText", id: "m8", at: 90 * s, endedAt: 95 * s, text: "Fixed. The chart card had a fixed width of `470px`, wider than your phone. It now takes the width of its column like the other cards, in `src/cards/chart.css`." },
        { kind: "usage", id: "m9", at: 96 * s, durationMs: 96 * s, tokensIn: 5200, tokensOut: 1400, tokensCached: 54_000, costUsd: 0.07, modelCalls: 5 },
      ],
    },
    {
      id: "made-up-2",
      number: 2,
      startedAt: 150 * s,
      endedAt: 171 * s,
      startedBy: "user",
      status: "finished",
      signals: [],
      items: [
        { kind: "userMessage", id: "n1", at: 150 * s, text: "Great. Now redraw the chart so I can read the lowest temperature." },
        { kind: "assistantText", id: "n2", at: 156 * s, endedAt: 160 * s, text: "I'll label the lowest point and leave the rest of the chart as it is." },
        { kind: "notice", notice: "error", id: "n3", at: 165 * s, text: "Claude Code could not read src/cards/chart.js", detail: "Error: EACCES: permission denied, open '/Users/dev/weather-station/src/cards/chart.js'" },
        { kind: "notice", notice: "usageLimit", id: "n4", at: 170 * s, text: "You have reached the 5-hour limit of your Claude plan. It resets at 21:00.", detail: "Your message is kept. You can send it again after the reset, or go on now with another Harness." },
        { kind: "usage", id: "n5", at: 171 * s, durationMs: 21 * s, tokensIn: 900, tokensOut: 210, tokensCached: 61_000, costUsd: 0.02, modelCalls: 2 },
        { kind: "suggestedMessage", id: "n6", at: 171 * s, text: "Label the lowest temperature in the chart, and make chart.js readable first" },
      ],
    },
  ],
}

export type SidebarSession = {
  id: string
  title: string
  state: SessionState
  harness: "Claude Code" | "Codex" | "Pi"
  age: string
  opens?: "recorded" | "made-up"
}
export type SidebarProject = { name: string; sessions: SidebarSession[] }

/** Made up around the two Sessions that open. */
export const sidebarProjects: SidebarProject[] = [
  {
    name: "dm-bench",
    sessions: [
      { id: "recorded", title: "Tests for the scripts and a docs site", state: "finished", harness: "Claude Code", age: "now", opens: "recorded" },
      { id: "d2", title: "Compare list libraries for long Sessions", state: "working", harness: "Codex", age: "4m" },
      { id: "d3", title: "Rename Thread to Session in the docs", state: "unread", harness: "Pi", age: "1h" },
      { id: "d4", title: "Pairing Link: how long is it valid", state: "finished", harness: "Claude Code", age: "2d" },
    ],
  },
  {
    name: "weather-station",
    sessions: [
      { id: "made-up", title: "Every kind of Session Item (made up)", state: "finished", harness: "Claude Code", age: "3h", opens: "made-up" },
      { id: "w2", title: "Move the sensor readings to SQLite", state: "waiting", harness: "Codex", age: "12m" },
      { id: "w3", title: "Night mode for the display", state: "finished", harness: "Claude Code", age: "5d" },
    ],
  },
  {
    name: "recipe-box",
    sessions: [
      { id: "r1", title: "Import recipes from photos", state: "waiting", harness: "Claude Code", age: "26m" },
      { id: "r2", title: "Shopping list groups the wrong items", state: "unread", harness: "Codex", age: "2h" },
      { id: "r3", title: "Scale ingredients to any number of guests", state: "finished", harness: "Pi", age: "8d" },
      { id: "r4", title: "Print layout for A5 cards", state: "finished", harness: "Claude Code", age: "11d" },
    ],
  },
]
