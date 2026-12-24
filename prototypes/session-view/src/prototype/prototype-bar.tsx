import { ChevronLeftIcon, ChevronRightIcon, HandIcon, MoonIcon, PauseIcon, PlayIcon, RotateCcwIcon, SlidersHorizontalIcon, SunIcon, XIcon } from "lucide-react"
import { useEffect, useState, type ReactNode } from "react"

import { cn } from "@/lib/utils"
import { holdAtNextRequest, setPaused, startLive, useReplay } from "@/session/replay"

import { FrameMeter } from "./frame-meter"
import { setSettings, useSettings, type Variant } from "./settings"

export const VARIANT_NAMES: Record<Variant, string> = {
  A: "Answer first",
  B: "Everything in the line",
  C: "Conversation and work side by side",
}
const ORDER: Variant[] = ["A", "B", "C"]

function turnVariant(current: Variant, by: number) {
  setSettings({ variant: ORDER[(ORDER.indexOf(current) + by + ORDER.length) % ORDER.length] })
}

function Choice<T extends string | number>({ label, value, options, onPick }: { label: string; value: T; options: [T, string][]; onPick: (value: T) => void }) {
  return (
    <div role="radiogroup" aria-label={label} className="flex shrink-0 rounded-md bg-black/10 p-0.5">
      {options.map(([option, name]) => (
        <button
          key={option}
          type="button"
          role="radio"
          aria-checked={option === value}
          onClick={() => onPick(option)}
          className={cn("h-7 min-w-8 rounded px-2 whitespace-nowrap max-lg:h-9 max-lg:flex-1", option === value ? "bg-black text-amber-200" : "hover:bg-black/10")}
        >
          {name}
        </button>
      ))}
    </div>
  )
}

function IconButton({ label, onClick, children }: { label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" aria-label={label} title={label} onClick={onClick} className="flex size-8 shrink-0 items-center justify-center rounded-md hover:bg-black/10 [&_svg]:size-4">
      {children}
    </button>
  )
}

function Labelled({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-1.5 max-lg:flex-col max-lg:items-stretch">
      <span className="font-medium whitespace-nowrap opacity-60">{label}</span>
      {children}
    </div>
  )
}

/** Not part of any design. It switches what the page shows and stays in the production build of this prototype. */
export function PrototypeBar() {
  const settings = useSettings()
  const { live, paused, starts } = useReplay()
  const [open, setOpen] = useState(false)
  const recorded = settings.session === "recorded"

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement
      if (target.closest("input, textarea, select, [contenteditable], [role=radiogroup], [role=menu]")) return
      if (event.altKey || event.metaKey || event.ctrlKey) return
      if (event.key === "ArrowLeft") turnVariant(settings.variant, -1)
      if (event.key === "ArrowRight") turnVariant(settings.variant, 1)
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [settings.variant])

  const controls = (
    <>
      <Labelled label="Replay">
        <Choice label="Replay" value={settings.mode} options={[["finished", "Finished"], ["live", "Live"]]} onPick={(mode) => setSettings({ mode, session: "recorded" })} />
      </Labelled>
      {settings.mode === "live" && recorded && (
        <Labelled label="from Turn">
          <select
            aria-label="Turn to start from"
            value={settings.turn}
            onChange={(event) => setSettings({ turn: Number(event.target.value) })}
            className="h-8 w-32 rounded-md bg-black/10 px-2 max-lg:h-10 max-lg:w-full"
          >
            {starts.map((start) => (
              <option key={start.number} value={start.number}>
                {start.number} · {start.label.slice(0, 60)}
              </option>
            ))}
          </select>
        </Labelled>
      )}
      {settings.mode === "live" && recorded && (
        <Labelled label="Speed">
          <Choice label="Speed" value={settings.speed} options={[[1, "1×"], [4, "4×"], [16, "16×"]]} onPick={(speed) => setSettings({ speed })} />
        </Labelled>
      )}
      {(recorded || settings.session === "made-up") && (
        <Labelled label="Length">
          <Choice label="Length" value={settings.length} options={[[1, "×1"], [5, "×5"]]} onPick={(length) => setSettings({ length })} />
        </Labelled>
      )}
      {recorded && (
        <Labelled label="Rewound (made up)">
          <Choice label="Rewound Turns" value={settings.rewound} options={[["hidden", "Hidden"], ["fold", "One row"], ["dimmed", "Dimmed"]]} onPick={(rewound) => setSettings({ rewound })} />
        </Labelled>
      )}
    </>
  )

  const theme = (
    <IconButton label={settings.theme === "dark" ? "Light theme" : "Dark theme"} onClick={() => setSettings({ theme: settings.theme === "dark" ? "light" : "dark" })}>
      {settings.theme === "dark" ? <SunIcon /> : <MoonIcon />}
    </IconButton>
  )

  return (
    <div className="relative z-60 shrink-0 border-t bg-background px-2 py-1 pb-[max(0.25rem,env(safe-area-inset-bottom))] text-xs">
      {open && (
        <div className="absolute inset-x-2 bottom-full mb-2 flex flex-col gap-3 rounded-xl bg-amber-300 p-3 text-black shadow-2xl lg:hidden">
          {controls}
        </div>
      )}
      <div className="mx-auto flex w-fit max-w-full items-center gap-1 rounded-lg bg-amber-300 px-1 text-black lg:gap-2.5 lg:px-2">
        <div className="flex min-w-0 items-center">
          <IconButton label="Previous variant" onClick={() => turnVariant(settings.variant, -1)}>
            <ChevronLeftIcon />
          </IconButton>
          <span className="min-w-0 truncate font-semibold lg:min-w-28 lg:text-center" title={VARIANT_NAMES[settings.variant]}>
            {settings.variant}
            <span className="max-xl:hidden"> · {settings.variant === "C" ? "Side by side" : VARIANT_NAMES[settings.variant]}</span>
          </span>
          <IconButton label="Next variant" onClick={() => turnVariant(settings.variant, 1)}>
            <ChevronRightIcon />
          </IconButton>
        </div>
        <div className="hidden items-center gap-2.5 lg:flex">{controls}</div>
        {settings.mode === "live" && recorded && (
          <div className="flex items-center">
            <IconButton label="Start again" onClick={startLive}>
              <RotateCcwIcon />
            </IconButton>
            {live && (
              <>
                <IconButton label={paused ? "Go on" : "Pause"} onClick={() => setPaused(!paused)}>
                  {paused ? <PlayIcon /> : <PauseIcon />}
                </IconButton>
                <IconButton label="Hold at the next Harness Request" onClick={() => holdAtNextRequest()}>
                  <HandIcon />
                </IconButton>
              </>
            )}
          </div>
        )}
        {theme}
        <FrameMeter />
        <span className="lg:hidden">
          <IconButton label="Prototype settings" onClick={() => setOpen(!open)}>
            {open ? <XIcon /> : <SlidersHorizontalIcon />}
          </IconButton>
        </span>
      </div>
    </div>
  )
}
