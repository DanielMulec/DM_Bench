const copyThroughATextField = (text: string, askedBy: HTMLElement): boolean => {
  const field = document.createElement("textarea");
  field.value = text;
  // Selecting a field that is not read-only opens the keyboard in a phone's browser (#52).
  field.readOnly = true;
  field.style.cssText = "position:fixed;top:0;left:0;opacity:0";
  document.body.append(field);
  field.select();
  try {
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    field.remove();
    askedBy.focus({ preventScroll: true });
  }
};

/**
 * Copies text, also on a page served over plain http, where the browser offers no clipboard
 * API, as a Remote's browser may be. When it copies through a field of its own, it hands the
 * focus back to the control that asked. Answers whether it worked.
 */
export const copyText = async (text: string, askedBy: HTMLElement): Promise<boolean> => {
  if (globalThis.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return copyThroughATextField(text, askedBy);
    }
  }
  return copyThroughATextField(text, askedBy);
};
