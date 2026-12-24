import { useEffect, useRef } from "react"

const WINDOW_MS = 5000

/** The longest frame and the count of frames over 50 ms in the last five seconds. Writes to the page without React. */
export function FrameMeter() {
  const longest = useRef<HTMLSpanElement>(null)
  const slow = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    let frames: { at: number; took: number }[] = []
    let last = performance.now()
    let shown = 0
    let handle = 0
    const tick = (time: number) => {
      // A hidden tab draws no frames; that gap says nothing about smoothness.
      if (time - last < 2000) frames.push({ at: time, took: time - last })
      last = time
      if (time - shown > 400) {
        shown = time
        frames = frames.filter((frame) => time - frame.at < WINDOW_MS)
        const max = Math.max(0, ...frames.map((frame) => frame.took))
        const over = frames.filter((frame) => frame.took > 50).length
        longest.current!.textContent = String(Math.round(max))
        slow.current!.textContent = String(over)
        slow.current!.parentElement!.dataset.slow = String(over > 0)
      }
      handle = requestAnimationFrame(tick)
    }
    handle = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(handle)
  }, [])
  return (
    <span
      data-frame-meter
      title="In the last 5 seconds: longest frame, and frames over 50 ms"
      className="flex shrink-0 flex-col font-mono text-[10px] leading-[1.15] tabular-nums"
    >
      <span>
        max <span ref={longest}>0</span> ms
      </span>
      <span className="data-[slow=true]:font-bold data-[slow=true]:text-red-700">
        <span ref={slow}>0</span> over 50
      </span>
    </span>
  )
}
