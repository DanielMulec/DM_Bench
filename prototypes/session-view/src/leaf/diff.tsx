import { memo, useEffect, useState, type ReactNode } from "react"

import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import type { Hunk } from "@/session/types"

const LANGUAGES: Record<string, string> = { py: "python", sh: "bash", md: "markdown", css: "css", json: "json", ts: "typescript", js: "javascript", html: "html" }
const LINES_PER_STEP = 40
const highlighted = new WeakMap<Hunk, ReactNode[]>()

/** Colours a hunk in steps, so a long diff never holds up a frame while the list scrolls. */
function useHighlightedHunk(hunk: Hunk, path: string, ready: boolean) {
  const [lines, setLines] = useState(() => highlighted.get(hunk))
  useEffect(() => {
    if (!ready) return
    const known = highlighted.get(hunk)
    if (known) return setLines(known)
    let stopped = false
    void import("@/lib/highlighter").then(({ loadHighlighter }) => loadHighlighter(LANGUAGES[path.split(".").at(-1) ?? ""] ?? "")).then(async (highlighter) => {
      if (!highlighter) return
      const done: ReactNode[] = []
      let state: Parameters<typeof highlighter.highlight>[1]
      for (let from = 0; from < hunk.lines.length; from += LINES_PER_STEP) {
        await new Promise((resolve) => setTimeout(resolve, 8))
        if (stopped) return
        const step = highlighter.highlight(hunk.lines.slice(from, from + LINES_PER_STEP).map((line) => line.text).join("\n"), state)
        done.push(...step.lines)
        state = step.state
      }
      highlighted.set(hunk, done)
      setLines(done)
    })
    return () => {
      stopped = true
    }
  }, [hunk, path, ready])
  return ready ? lines : undefined
}

const HunkLines = memo(function HunkLines({ hunk, path, limit, ready }: { hunk: Hunk; path: string; limit: number; ready: boolean }) {
  const colours = useHighlightedHunk(hunk, path, ready)
  let before = hunk.oldStart
  let after = hunk.newStart
  return hunk.lines.slice(0, limit).map((line, index) => {
    const number = line.sign === "-" ? before : after
    if (line.sign !== "+") before++
    if (line.sign !== "-") after++
    return (
      <div key={index} data-sign={line.sign} className="diff-line flex">
        <span className="w-9 shrink-0 pr-2 text-right text-muted-foreground/60 tabular-nums select-none">{number}</span>
        <span
          className={cn("w-4 shrink-0 select-none", line.sign === "+" && "text-added", line.sign === "-" && "text-removed")}
        >
          {line.sign === "-" ? "−" : line.sign}
        </span>
        <span className="pr-4">{colours?.[index] ?? line.text}</span>
      </div>
    )
  })
})

/** The changes to one file. `lines` limits its height; the rest opens on demand. */
export const Diff = memo(function Diff({
  hunks,
  path,
  lines = Infinity,
  ready = true,
  rebuilt,
  className,
}: {
  hunks: Hunk[]
  path: string
  lines?: number
  ready?: boolean
  rebuilt?: boolean
  className?: string
}) {
  const [all, setAll] = useState(false)
  const total = hunks.reduce((sum, hunk) => sum + hunk.lines.length, 0)
  const cut = !all && total > lines + 4
  let left = cut ? lines : Infinity
  return (
    <div className={cn("min-w-0", className)}>
      {rebuilt && <p className="border-b border-dashed px-3 py-1.5 font-sans text-xs text-muted-foreground">diff rebuilt from the folder, not from the harness</p>}
      <div className="overflow-x-auto overscroll-x-contain [scrollbar-width:thin]">
        <pre className="w-max min-w-full py-1.5 font-mono text-xs leading-5" dir="ltr">
          {hunks.map((hunk, index) => {
            if (left <= 0) return null
            const limit = left
            left -= hunk.lines.length
            return (
              <div key={index}>
                {index > 0 && <div className="my-1 pl-13 text-muted-foreground/50 select-none">⋯</div>}
                <HunkLines hunk={hunk} path={path} limit={limit} ready={ready} />
              </div>
            )
          })}
        </pre>
      </div>
      {(cut || all) && (
        <Button variant="ghost" size="sm" className="h-8 w-full rounded-t-none text-xs text-muted-foreground" onClick={() => setAll(!all)}>
          {all ? "Show less" : `Show all ${total} lines`}
        </Button>
      )}
    </div>
  )
})

export function LineCounts({ added, removed, className }: { added: number; removed: number; className?: string }) {
  return (
    <span className={cn("shrink-0 font-mono text-xs tabular-nums", className)}>
      <span className="text-added">+{added}</span>
      {removed > 0 && <span className="ml-1.5 text-removed">−{removed}</span>}
    </span>
  )
}
