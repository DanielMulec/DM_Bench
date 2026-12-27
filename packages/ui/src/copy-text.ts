/**
 * Copies text, also on a page served over plain http, where the browser offers no clipboard
 * API, as a Remote's browser may be, and hands the focus back to the control that asked.
 * Answers whether it worked.
 */
export const copyText = async (text: string, askedBy: HTMLElement): Promise<boolean> => {
  if (globalThis.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // The page may not use the clipboard here; the old way may still work.
    }
  }
  const field = document.createElement("textarea");
  field.value = text;
  // Read-only, so that no phone keyboard opens.
  field.readOnly = true;
  field.style.cssText = "position:fixed;top:0;left:0;opacity:0";
  document.body.append(field);
  field.select();
  const copied = document.execCommand("copy");
  field.remove();
  askedBy.focus({ preventScroll: true });
  return copied;
};
