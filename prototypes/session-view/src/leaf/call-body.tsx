import type { HarnessRequest, ToolCall } from "@/session/types"

import { Output } from "./output"

/** What an opened tool call shows: the command, what came back, and what you answered if you said no. */
export function CallBody({ call, request, lines = 12 }: { call: ToolCall; request?: HarnessRequest; lines?: number }) {
  const command = call.name === "Bash" ? String(call.input.command ?? "") : ""
  const denied = request?.answer && !request.answer.allowed ? request.answer.message : undefined
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      {command && <Output text={command} lines={6} className="[&_pre]:text-foreground/90" />}
      {call.name === "SendMessage" && <Output text={String(call.input.message ?? "")} lines={6} className="[&_pre]:text-foreground/90" />}
      {denied ? (
        <p className="text-[13px] text-waiting">You denied this: “{denied}”</p>
      ) : (
        call.output !== undefined && <Output text={call.output} lines={lines} failed={call.status === "failed"} />
      )}
    </div>
  )
}
