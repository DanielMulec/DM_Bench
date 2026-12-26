/**
 * Every text of the interface, in English, behind the one function `text`. No component
 * holds a text of its own, so that a second language changes no component.
 */
const english = {
  "frame.connecting": "Connecting to DM Bench…",
  "frame.unreachable": "DM Bench cannot be reached: {reason}",
  "frame.refused": "That did not work: {reason}",
  "frame.emptyState.title": "Start with a folder",
  "frame.emptyState.body":
    "Pick a folder to work in. It becomes a Project, and a Session opens in it.",
  "frame.pickFolder": "Pick a folder",
  "frame.newSession": "New Session",
  "frame.openProject": "Project",
  "frame.mainArea": "Session",
} as const;

export type TextKey = keyof typeof english;

/** The interface's text for a key, with each `{name}` in it replaced by its value. */
export const text = (key: TextKey, values: Readonly<Record<string, string>> = {}): string =>
  english[key].replaceAll(/\{(\w+)\}/gu, (whole, name: string) => values[name] ?? whole);
