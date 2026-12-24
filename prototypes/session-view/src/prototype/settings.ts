import { useSyncExternalStore } from "react"

import type { RewoundDisplay } from "../session/select.ts"

export type Variant = "A" | "B" | "C"

/** Everything the prototype bar switches. It lives in the URL, so a reload or a shared link shows the same thing. */
export type Settings = {
  variant: Variant
  /** `recorded`, `made-up`, another entry of the sidebar, or `new-<n>-<Project>`. */
  session: string
  mode: "finished" | "live"
  turn: number
  speed: 1 | 4 | 16
  length: 1 | 5
  rewound: RewoundDisplay
  theme: "dark" | "light"
}

const DEFAULTS: Settings = { variant: "A", session: "recorded", mode: "finished", turn: 2, speed: 1, length: 1, rewound: "fold", theme: "dark" }

function read(): Settings {
  const params = new URLSearchParams(location.search)
  const value = <K extends keyof Settings>(key: K) => (params.get(key) ?? DEFAULTS[key]) as Settings[K]
  return {
    variant: (value("variant").toUpperCase() as Variant) || "A",
    session: value("session"),
    mode: value("mode"),
    turn: Number(value("turn")),
    speed: Number(value("speed")) as Settings["speed"],
    length: Number(value("length")) as Settings["length"],
    rewound: value("rewound"),
    theme: value("theme"),
  }
}

let settings = read()
const listeners = new Set<(settings: Settings, before: Settings) => void>()

export const getSettings = () => settings
export function onSettings(listener: (settings: Settings, before: Settings) => void) {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}
export function setSettings(patch: Partial<Settings>) {
  const before = settings
  settings = { ...settings, ...patch }
  const params = new URLSearchParams()
  for (const key of Object.keys(DEFAULTS) as (keyof Settings)[]) {
    if (key === "variant" || settings[key] !== DEFAULTS[key]) params.set(key, String(settings[key]))
  }
  history.replaceState(null, "", `?${params}`)
  listeners.forEach((listener) => listener(settings, before))
}
export function useSettings() {
  return useSyncExternalStore(onSettings, getSettings)
}
