import { memo, useState } from "react"

import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

/** What a tool returned, cut to a readable length until asked for more. */
export const Output = memo(function Output({
  text,
  lines = 12,
  failed,
  className,
}: {
  text: string
  lines?: number
  failed?: boolean
  className?: string
}) {
  const [all, setAll] = useState(false)
  const rows = text.replace(/\n+$/, "").split("\n")
  const cut = rows.length > lines + 3
  return (
    <div className={cn("min-w-0 overflow-hidden rounded-md bg-foreground/[0.04]", className)}>
      <pre
        className={cn(
          "max-h-[60dvh] overflow-auto overscroll-x-contain px-3 py-2 font-mono text-xs leading-5 whitespace-pre-wrap wrap-anywhere text-muted-foreground [scrollbar-width:thin]",
          failed && "text-removed"
        )}
      >
        {(cut && !all ? rows.slice(0, lines) : rows).join("\n").slice(0, all ? 60_000 : 4_000) || "No output"}
      </pre>
      {cut && (
        <Button variant="ghost" size="sm" className="h-8 w-full rounded-t-none text-xs text-muted-foreground" onClick={() => setAll(!all)}>
          {all ? "Show less" : `Show all ${rows.length} lines`}
        </Button>
      )}
    </div>
  )
})
