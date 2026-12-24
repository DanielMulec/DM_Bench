import { execFileSync } from "node:child_process"
import { homedir } from "node:os"
import { writeFileSync } from "node:fs"

import type { DiffLine, Hunk } from "../src/session/types.ts"

// A file changed by a shell command has no diff in the recording. This builds it from the scratch clone the
// recording was made on. Only Turn 2 has such a file: its command wrote check-records.py once and nothing touched it later,
// so the clone's last commit holds exactly what that command left behind.

const CLONE = `${homedir()}/Projekte/dm-bench-scratch/session-view-capture/dm-bench`
const CHANGES = [{ after: "toolu_01KWFA18q7CuvppTdFUrES25", path: "scripts/check-records.py", from: "3019689", to: "3e7b2ab" }]

/** The same two replacements the redacted recording went through, as far as this file needs them. */
const redact = (text: string) => text.replaceAll("Daniel", "Alex").replaceAll(homedir(), "/Users/dev")

function hunksOf(diff: string): Hunk[] {
  const hunks: Hunk[] = []
  for (const line of diff.trimEnd().split("\n")) {
    const head = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line)
    if (head) hunks.push({ oldStart: Number(head[1]), newStart: Number(head[2]), lines: [] })
    else if (hunks.length && /^[ +-]/.test(line)) hunks.at(-1)!.lines.push({ sign: line[0] as DiffLine["sign"], text: line.slice(1) })
  }
  return hunks
}

const rebuilt = CHANGES.map(({ after, path, from, to }) => {
  const diff = redact(execFileSync("git", ["-C", CLONE, "diff", from, to, "--", path], { encoding: "utf8" }))
  if (/daniel|mulec/i.test(diff)) throw new Error(`${path} still holds personal data`)
  return { after, path, hunks: hunksOf(diff) }
})
writeFileSync("recording/rebuilt-diffs.json", JSON.stringify(rebuilt))
console.log(rebuilt.map(({ path, hunks }) => `${path}: ${hunks.length} hunks`).join("\n"))
