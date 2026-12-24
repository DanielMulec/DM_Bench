import { deepStrictEqual } from "node:assert"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"

import { SessionBuilder, type RecordedLine } from "../src/session/recording.ts"
import type { Hunk } from "../src/session/types.ts"

// Turns the recording into the two files the page loads: finished.json, the Session as it stands at the end,
// and live.json, the lines the live replay plays, without the fields the page never reads.

/* eslint-disable @typescript-eslint/no-explicit-any -- the recording is read as is. */
const recorded: RecordedLine[] = readFileSync("recording/fixture.jsonl", "utf8")
  .trimEnd()
  .split("\n")
  .map((line) => JSON.parse(line))

/** Where the replaced text starts in the file, from the file as it was right before the edit. */
const firstLines: Record<string, number> = {}
for (const { msg } of recorded) {
  const result = msg?.tool_use_result
  if (!result?.originalFile || !result.oldString) continue
  const at = result.originalFile.indexOf(result.oldString)
  if (at >= 0) firstLines[msg.message.content[0].tool_use_id] = result.originalFile.slice(0, at).split("\n").length
}

const REBUILT = "recording/rebuilt-diffs.json"
const rebuilt: { after: string; path: string; hunks: Hunk[] }[] = existsSync(REBUILT) ? JSON.parse(readFileSync(REBUILT, "utf8")) : []
const lines = recorded.flatMap((line) => {
  const result = line.msg?.type === "user" ? line.msg.message.content[0] : undefined
  const changes = rebuilt.filter((change) => change.after === result?.tool_use_id)
  return [line, ...changes.map((change): RecordedLine => ({ t: line.t, rebuiltChange: change }))]
})

function withoutUnread(line: RecordedLine): RecordedLine {
  const { t, msg, permissionResponse } = line
  if (permissionResponse) {
    const { behavior, message, updatedInput } = permissionResponse.result
    return { t, permissionResponse: { toolUseID: permissionResponse.toolUseID, result: { behavior, message, updatedInput: { answers: updatedInput?.answers } } } }
  }
  if (msg?.type === "stream_event") return { t, msg: { type: msg.type, event: msg.event, parent_tool_use_id: msg.parent_tool_use_id ?? undefined } }
  if (msg?.type === "assistant") {
    const { content, usage } = msg.message
    return { t, msg: { type: msg.type, parent_tool_use_id: msg.parent_tool_use_id, message: { content, usage } } }
  }
  if (msg?.type === "user" && msg.message.content[0]?.type === "tool_result") {
    const { structuredPatch, task } = msg.tool_use_result ?? {}
    return { t, msg: { type: msg.type, message: msg.message, tool_use_result: { structuredPatch, task } } }
  }
  return line
}

function finished(played: RecordedLine[]) {
  const builder = new SessionBuilder(firstLines)
  for (const line of played) builder.read(line)
  builder.settle()
  return JSON.parse(JSON.stringify(builder.session))
}

const short: RecordedLine[] = JSON.parse(JSON.stringify(lines.map(withoutUnread)))
const session = finished(lines)
deepStrictEqual(finished(short), session, "the shortened lines must give the same Session")

mkdirSync("public/recording", { recursive: true })
writeFileSync("public/recording/finished.json", JSON.stringify(session))
writeFileSync("public/recording/live.json", JSON.stringify({ firstLines, lines: short }))
console.log(`${recorded.length} recorded lines, ${session.turns.length} Turns, ${Object.keys(firstLines).length} edits with their line numbers, ${rebuilt.length} rebuilt diffs`)
