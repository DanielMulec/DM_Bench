/** Copies text also over plain http, where the browser offers no clipboard API. Says whether it worked. */
export async function copyText(text: string) {
  if (navigator.clipboard) {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {
      // Not allowed here: try the old way.
    }
  }
  const before = document.activeElement
  const field = document.createElement("textarea")
  field.value = text
  // Read-only, so that no phone keyboard opens.
  field.readOnly = true
  field.style.cssText = "position:fixed;top:0;left:0;opacity:0"
  document.body.append(field)
  field.select()
  const copied = document.execCommand("copy")
  field.remove()
  if (before instanceof HTMLElement) before.focus({ preventScroll: true })
  return copied
}
