import { ChevronDownIcon } from "lucide-react"
import { useState, type ReactNode } from "react"

import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { cn } from "@/lib/utils"
import { permissionModeName } from "@/session/recording"

type HarnessOption = { name: string; values: { id: string; name: string; about: string }[] }

// As a Harness Adapter would declare them for Claude Code.
export const HARNESS_OPTIONS = {
  model: {
    name: "Model",
    values: [
      { id: "claude-sonnet-5-6", name: "Sonnet 5.6", about: "Everyday work" },
      { id: "claude-opus-5-6", name: "Opus 5.6", about: "Hard problems, uses the limit faster" },
      { id: "claude-haiku-5-5", name: "Haiku 5.5", about: "Quick and small tasks" },
    ],
  },
  thinking: {
    name: "Thinking level",
    values: [
      { id: "low", name: "Low", about: "Answers fast" },
      { id: "medium", name: "Medium", about: "" },
      { id: "high", name: "High", about: "Thinks longer before acting" },
      { id: "xhigh", name: "Extra high", about: "Slowest, most careful" },
    ],
  },
  permissionMode: {
    name: "Permission mode",
    values: [
      { id: "default", name: permissionModeName("default"), about: "Asks before it edits or runs something" },
      { id: "acceptEdits", name: permissionModeName("acceptEdits"), about: "Edits files freely, asks before commands" },
      { id: "plan", name: permissionModeName("plan"), about: "Reads and plans, changes nothing" },
      { id: "bypassPermissions", name: permissionModeName("bypassPermissions"), about: "Never asks" },
    ],
  },
} satisfies Record<string, HarnessOption>

export type OptionName = keyof typeof HARNESS_OPTIONS

export function valueName(option: OptionName, id: string) {
  return HARNESS_OPTIONS[option].values.find((value) => value.id === id)?.name ?? id
}

/** One Harness Option as a small menu. It changes the label and sends nothing. */
export function HarnessOptionMenu({
  option,
  value,
  icon,
  className,
  hideName,
}: {
  option: OptionName
  value: string
  icon?: ReactNode
  className?: string
  hideName?: boolean
}) {
  const [picked, setPicked] = useState<{ from: string; to: string } | null>(null)
  const current = picked?.from === value ? picked.to : value
  const { name, values }: HarnessOption = HARNESS_OPTIONS[option]
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="sm"
            aria-label={`${name}: ${valueName(option, current)}`}
            className={cn("h-8 min-w-0 gap-1.5 px-2 text-[13px] font-normal text-muted-foreground", className)}
          />
        }
      >
        {icon}
        <span className={cn("truncate", hideName && "max-sm:sr-only")}>{valueName(option, current)}</span>
        <ChevronDownIcon className="size-3 opacity-60" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" side="top" className="w-64">
        <DropdownMenuGroup>
          <DropdownMenuLabel>{name}</DropdownMenuLabel>
        </DropdownMenuGroup>
        <DropdownMenuRadioGroup value={current} onValueChange={(to) => setPicked({ from: value, to: String(to) })}>
          {values.map((entry) => (
            <DropdownMenuRadioItem key={entry.id} value={entry.id} className="items-start">
              <span className="flex flex-col">
                {entry.name}
                {entry.about && <span className="text-xs text-muted-foreground">{entry.about}</span>}
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** How full the context window is, as a ring. */
export function ContextRing({ used, size, weekly }: { used: number; size: number; weekly?: number }) {
  const share = Math.min(1, used / size)
  const label = `Context: ${Math.round(used / 1000)}k of ${Math.round(size / 1000)}k tokens${weekly === undefined ? "" : `. Weekly limit: ${Math.round(weekly * 100)}% used`}`
  return (
    <span title={label} aria-label={label} role="img" className="flex size-8 shrink-0 items-center justify-center">
      <svg viewBox="0 0 20 20" className="size-4 -rotate-90">
        <circle cx="10" cy="10" r="8" fill="none" strokeWidth="2.5" className="stroke-foreground/15" />
        <circle cx="10" cy="10" r="8" fill="none" strokeWidth="2.5" pathLength="100" strokeDasharray={`${Math.max(2, share * 100)} 100`} className="stroke-muted-foreground" />
      </svg>
    </span>
  )
}
