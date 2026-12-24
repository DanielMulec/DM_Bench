import { ArrowDownIcon } from "lucide-react"
import { useEffect, useLayoutEffect, useRef, useState, type ReactElement, type ReactNode } from "react"
import { Virtualizer, type VirtualizerHandle } from "virtua"

import { cn } from "@/lib/utils"

const TOP_SPACE = 20

/** Where the reader is, so that switching the variant keeps the same Turn in view. */
const place: { turnId?: string; atEnd: boolean } = { atEnd: true }
const lists = new Set<() => void>()
/** After sending: back to the end of the conversation, wherever the reader was. */
export const followEnd = () => lists.forEach((toEnd) => toEnd())
export const turnInView = () => (place.atEnd ? null : (place.turnId ?? null))

/**
 * A long, scrolling list that only mounts the rows near the viewport.
 * It follows new content at the end until the reader scrolls up, and again once they are back at the end.
 */
export function SessionList<Row extends { id: string; turnId: string }>({
  rows,
  children,
  className,
  jumpLabel = "Latest",
  jumpClassName,
  keepsPlace = false,
  startsAtEnd = true,
  showRow,
  footer,
}: {
  rows: Row[]
  children: (row: Row) => ReactElement
  className?: string
  jumpLabel?: ReactNode
  jumpClassName?: string
  keepsPlace?: boolean
  startsAtEnd?: boolean
  /** A row to bring into view, for example a Harness Request further up. A new object asks again. */
  showRow?: { id: string } | null
  footer?: ReactNode
}) {
  const scroller = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const list = useRef<VirtualizerHandle>(null)
  const following = useRef(startsAtEnd)
  const readerMoves = useRef(false)
  const lastTop = useRef(0)
  const [away, setAway] = useState(false)

  useLayoutEffect(() => {
    if (!keepsPlace || place.atEnd) return
    const index = rows.findIndex((row) => row.turnId === place.turnId)
    if (index < 0) return
    following.current = false
    list.current?.scrollToIndex(index, { align: "start", offset: -TOP_SPACE })
    // Only when the list appears; afterwards the reader decides.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const element = scroller.current!
    const toEnd = () => {
      if (following.current) element.scrollTop = element.scrollHeight
    }
    const observer = new ResizeObserver(toEnd)
    observer.observe(element)
    observer.observe(content.current!)
    toEnd()
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    if (!showRow) return
    const index = rows.findIndex((row) => row.id === showRow.id)
    if (index < 0) return
    following.current = false
    list.current?.scrollToIndex(index, { align: "center" })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showRow])

  useEffect(() => {
    if (!keepsPlace) return
    const toEnd = () => {
      following.current = true
      scroller.current!.scrollTop = scroller.current!.scrollHeight
    }
    lists.add(toEnd)
    return () => void lists.delete(toEnd)
  }, [keepsPlace])

  const onScroll = () => {
    const element = scroller.current!
    const top = element.scrollTop
    const fromEnd = element.scrollHeight - top - element.clientHeight
    if (fromEnd < 16) {
      following.current = true
      readerMoves.current = false
    } else if (readerMoves.current && top < lastTop.current) following.current = false
    lastTop.current = top
    setAway(!following.current && fromEnd > 240)
    if (keepsPlace) {
      place.atEnd = following.current
      place.turnId = rows[list.current?.findItemIndex(top + element.clientHeight / 3) ?? 0]?.turnId
    }
  }
  const moves = () => {
    readerMoves.current = true
  }

  return (
    <div className="relative min-h-0 flex-1">
      <div
        ref={scroller}
        data-session-list
        tabIndex={-1}
        className="session-scroll h-full overflow-x-hidden overflow-y-auto outline-none"
        onScroll={onScroll}
        onWheel={moves}
        onTouchMove={moves}
        onKeyDown={moves}
        onPointerDown={(event) => event.target === scroller.current && moves()}
      >
        <div ref={content} className={className}>
          <div style={{ height: TOP_SPACE }} />
          <Virtualizer ref={list} data={rows} scrollRef={scroller} startMargin={TOP_SPACE} bufferSize={600}>
            {(row) => <div key={row.id}>{children(row)}</div>}
          </Virtualizer>
          {footer}
          <div className="h-6" />
        </div>
      </div>
      <button
        type="button"
        onClick={() => {
          following.current = true
          scroller.current!.scrollTop = scroller.current!.scrollHeight
        }}
        className={cn(
          "absolute bottom-3 left-1/2 flex h-9 -translate-x-1/2 items-center gap-1.5 rounded-full border bg-popover px-3.5 text-xs font-medium text-popover-foreground shadow-lg transition-[opacity,translate] duration-150",
          !away && "pointer-events-none translate-y-2 opacity-0",
          jumpClassName
        )}
        tabIndex={away ? 0 : -1}
      >
        <ArrowDownIcon className="size-3.5" />
        {jumpLabel}
      </button>
    </div>
  )
}
