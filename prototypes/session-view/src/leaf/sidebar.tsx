import { FolderIcon, MenuIcon, PlusIcon } from "lucide-react"
import { useState, type ReactNode } from "react"

import { Button } from "@/components/ui/button"
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet"
import { cn } from "@/lib/utils"
import { setSettings, useSettings } from "@/prototype/settings"
import { focusMessageBox } from "@/session/draft"
import type { SidebarSession } from "@/session/made-up"
import { openNewSession, useReplay, useSidebarProjects } from "@/session/replay"
import type { SessionState } from "@/session/types"

import { SessionStateMark, STATE_WORDS } from "./marks"

/** The recorded Session shows its state in the replay, all others are made up. */
export function stateInSidebar(entry: SidebarSession, live: SessionState): SessionState {
  return entry.id === "recorded" ? live : entry.state
}

export function useOpenedSession() {
  const { session } = useSettings()
  return { opened: session, openSession: (entry: SidebarSession) => setSettings({ session: entry.id }) }
}

export function SidebarHead({ onPick }: { onPick?: () => void }) {
  const { session } = useReplay()
  const project = session?.project ?? ""
  return (
    <div className="flex h-12 shrink-0 items-center justify-between pr-2 pl-4">
      <span className="text-[15px] font-semibold tracking-tight">DM Bench</span>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={`New Session in ${project}`}
        title={`New Session in ${project}`}
        className="text-muted-foreground max-md:size-10"
        onClick={() => {
          openNewSession(project)
          // Already in an empty Session: nothing opens, so show where to write.
          if (session?.made === "new" && !session.turns.length) focusMessageBox()
          onPick?.()
        }}
      >
        <PlusIcon />
      </Button>
    </div>
  )
}

/** Projects with their Sessions underneath. Variants A and C use it. */
export function ProjectSidebar({ state, onPick }: { state: SessionState; onPick?: () => void }) {
  const { opened, openSession } = useOpenedSession()
  const sidebarProjects = useSidebarProjects()
  return (
    <nav aria-label="Projects and Sessions" className="flex h-full min-h-0 flex-col bg-sidebar text-sidebar-foreground">
      <SidebarHead onPick={onPick} />
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
        {sidebarProjects.map((project) => (
          <section key={project.name} className="mt-4 first:mt-1">
            <h2 className="flex h-7 items-center gap-2 px-2 text-[13px] text-muted-foreground">
              <FolderIcon className="size-3.5" />
              {project.name}
            </h2>
            <ul>
              {project.sessions.map((entry) => {
                const entryState = stateInSidebar(entry, state)
                const quiet = entryState === "finished"
                return (
                  <li key={entry.id}>
                    <button
                      type="button"
                      aria-current={opened === entry.id || undefined}
                      onClick={() => {
                        openSession(entry)
                        onPick?.()
                      }}
                      className="flex h-8 w-full items-center gap-2 rounded-md pr-2 pl-[1.875rem] text-left text-[13px] hover:bg-sidebar-accent/60 aria-current:bg-sidebar-accent max-md:h-11 max-md:text-sm"
                    >
                      <span className={cn("min-w-0 flex-1 truncate", entryState === "unread" && "font-semibold", quiet && opened !== entry.id && "text-sidebar-foreground/75")}>
                        {entry.title}
                      </span>
                      {entryState === "waiting" ? (
                        <span className="shrink-0 rounded-full bg-waiting/15 px-2 py-0.5 text-[11px] font-medium text-waiting">needs you</span>
                      ) : quiet ? (
                        <span className="shrink-0 text-[11px] text-muted-foreground/70 tabular-nums">{entry.age}</span>
                      ) : (
                        <SessionStateMark state={entryState} />
                      )}
                    </button>
                  </li>
                )
              })}
            </ul>
          </section>
        ))}
      </div>
    </nav>
  )
}

/** Below 768 px the sidebar opens as a sheet from the header. */
export function SidebarSheet({ children, attention }: { children: (close: () => void) => ReactNode; attention?: boolean }) {
  const [open, setOpen] = useState(false)
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger render={<Button variant="ghost" size="icon" aria-label="Sessions" className="relative -ml-1.5 size-10 shrink-0 md:hidden" />}>
        <MenuIcon className="size-5" />
        {attention && <span className="absolute top-2 right-2 size-2 rounded-full bg-waiting" />}
      </SheetTrigger>
      <SheetContent side="left" showCloseButton={false} className="bottom-11! h-auto! w-[19rem] max-w-[85vw] gap-0 p-0">
        <SheetHeader className="sr-only">
          <SheetTitle>Sessions</SheetTitle>
          <SheetDescription>Pick a Session</SheetDescription>
        </SheetHeader>
        {children(() => setOpen(false))}
      </SheetContent>
    </Sheet>
  )
}

/** What a Session shows before its first message. */
export function EmptySession({ project, className }: { project: string; className?: string }) {
  return (
    <div className={cn("flex min-h-0 flex-1 flex-col justify-end gap-1 pb-6", className)}>
      <p className="flex items-center gap-1.5 text-sm text-muted-foreground">
        <FolderIcon className="size-3.5" /> {project}
      </p>
      <p className="text-xl font-medium tracking-tight text-balance">What should Claude Code do?</p>
      <p className="text-sm text-muted-foreground">Nothing has happened in this Session yet. Your first message starts it, with the options picked below.</p>
    </div>
  )
}

export function SidebarOnlySession() {
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1 px-8 text-center text-sm text-muted-foreground">
      <p className="text-foreground">This Session only exists in the sidebar.</p>
      <p>It is made up to show the states. Two Sessions open: the recorded one in dm-bench, and the made-up one in weather-station.</p>
    </div>
  )
}

export { STATE_WORDS }
