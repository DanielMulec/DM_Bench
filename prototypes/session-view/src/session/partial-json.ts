/** Reads the JSON a Harness has streamed so far by closing what is still open. Null when it stops at an unreadable spot. */
export function parsePartialJson(text: string): Record<string, unknown> | null {
  const closers: string[] = []
  let inString = false
  let escaped = false
  for (const char of text) {
    if (escaped) escaped = false
    else if (inString) {
      if (char === "\\") escaped = true
      else if (char === '"') inString = false
    } else if (char === '"') inString = true
    else if (char === "{") closers.push("}")
    else if (char === "[") closers.push("]")
    else if (char === "}" || char === "]") closers.pop()
  }
  let open = escaped ? text.slice(0, -1) : text
  open = open.replace(/\\u[0-9a-fA-F]{0,3}$/, "")
  try {
    return JSON.parse(open + (inString ? '"' : "") + closers.reverse().join("")) as Record<string, unknown>
  } catch {
    return null
  }
}
