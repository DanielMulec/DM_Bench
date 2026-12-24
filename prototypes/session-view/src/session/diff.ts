import type { DiffLine, Hunk } from "./types.ts"

type StructuredHunk = { oldStart: number; newStart: number; lines: string[] }

export function fromStructuredPatch(patch: StructuredHunk[]): Hunk[] {
  return patch.map((hunk) => ({
    oldStart: hunk.oldStart,
    newStart: hunk.newStart,
    lines: hunk.lines
      .filter((line) => !line.startsWith("\\"))
      .map((line) => ({ sign: (line[0] === "+" || line[0] === "-" ? line[0] : " ") as DiffLine["sign"], text: line.slice(1) })),
  }))
}

export function newFile(content: string): Hunk[] {
  const lines = content.replace(/\n$/, "").split("\n")
  return [{ oldStart: 0, newStart: 1, lines: lines.map((text) => ({ sign: "+", text })) }]
}

/** Good enough before the Harness has sent the real patch: shared first and last lines are context, the middle is replaced. */
export function fromReplacement(before: string, after: string, firstLine = 1): Hunk[] {
  const a = before.split("\n")
  const b = after.split("\n")
  let head = 0
  while (head < a.length && head < b.length && a[head] === b[head]) head++
  let tail = 0
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++
  const lines: DiffLine[] = [
    ...a.slice(0, head).map((text) => ({ sign: " " as const, text })),
    ...a.slice(head, a.length - tail).map((text) => ({ sign: "-" as const, text })),
    ...b.slice(head, b.length - tail).map((text) => ({ sign: "+" as const, text })),
    ...a.slice(a.length - tail).map((text) => ({ sign: " " as const, text })),
  ]
  return [{ oldStart: firstLine, newStart: firstLine, lines }]
}

/** The last lines of a hunk, with their own line numbers. */
export function endOfHunk(hunk: Hunk, count: number): Hunk {
  const skipped = hunk.lines.slice(0, -count)
  return {
    oldStart: hunk.oldStart + skipped.filter((line) => line.sign !== "+").length,
    newStart: hunk.newStart + skipped.filter((line) => line.sign !== "-").length,
    lines: hunk.lines.slice(-count),
  }
}

export function countLines(hunks: Hunk[]) {
  let added = 0
  let removed = 0
  for (const hunk of hunks) {
    for (const line of hunk.lines) {
      if (line.sign === "+") added++
      if (line.sign === "-") removed++
    }
  }
  return { added, removed }
}
