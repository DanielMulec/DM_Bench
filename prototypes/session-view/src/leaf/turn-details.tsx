import { cn } from "@/lib/utils"
import { duration, partsOfTurn, tokens } from "@/session/select"
import type { Turn } from "@/session/types"

/** Usage of a Turn, and the messages of the Harness that have no Session Item of their own, so nothing it sent stays unseen. */
export function TurnDetails({ turn, className }: { turn: Turn; className?: string }) {
  const { usage } = partsOfTurn(turn)
  const facts = usage && [
    ["Time", duration(usage.durationMs)],
    ["Model calls", String(usage.modelCalls)],
    ["Tokens written", tokens(usage.tokensOut)],
    ["Tokens read", tokens(usage.tokensIn)],
    ["Read from cache", tokens(usage.tokensCached)],
    ...(usage.costUsd === undefined ? [] : [["List price", `$${usage.costUsd.toFixed(2)}`]]),
  ]
  return (
    <div className={cn("flex min-w-0 flex-col gap-3 text-xs", className)}>
      {facts && (
        <dl className="grid grid-cols-[repeat(auto-fit,minmax(6.5rem,1fr))] gap-x-4 gap-y-2">
          {facts.map(([name, value]) => (
            <div key={name}>
              <dt className="text-muted-foreground">{name}</dt>
              <dd className="font-mono tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>
      )}
      {turn.signals.length > 0 && (
        <details className="group">
          <summary className="cursor-pointer text-muted-foreground hover:text-foreground">
            {turn.signals.reduce((sum, signal) => sum + signal.count, 0)} more messages from Claude Code that only change the state
          </summary>
          <ul className="mt-2 flex flex-col gap-1">
            {turn.signals.map((signal) => (
              <li key={signal.type}>
                <details>
                  <summary className="cursor-pointer">
                    <span className="font-mono">{signal.type}</span> ×{signal.count}
                    <span className="text-muted-foreground">, shown as {signal.shownAs}</span>
                  </summary>
                  <Raw value={signal.first} />
                </details>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  )
}

export function Raw({ value }: { value: unknown }) {
  return (
    <pre className="my-1.5 max-h-60 overflow-auto rounded-md bg-foreground/[0.04] p-2.5 font-mono text-[11px] leading-4 whitespace-pre-wrap wrap-anywhere text-muted-foreground">
      {JSON.stringify(value, null, 2).slice(0, 6000)}
    </pre>
  )
}
