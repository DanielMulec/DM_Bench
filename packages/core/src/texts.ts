/**
 * Every text of the interface, in English, behind the one function `text`. No component
 * holds a text of its own, so that a second language changes no component.
 */
const english = {
  "window.title": "DM Bench",
  "frame.connecting": "Connecting to DM Bench…",
  "frame.emptyState.title": "Start with a folder",
  "frame.emptyState.body":
    "Pick a folder to work in. It becomes a Project, and a Session opens in it.",
  "frame.pickFolder": "Pick a folder",
  "problem.noShellChannel": "This page has no channel to the Shell.",
  "problem.shellFailed": "The Shell could not do that: {detail}",
  "problem.hostRefused": "The Host refused: {detail}",
  "problem.projectGone": "The Host no longer has this Project.",
  "problem.hostUnreachable": "DM Bench cannot reach its Host: {detail}",
  "frame.newSession": "New Session",
  "frame.openProject": "Project",
  "frame.mainArea": "Session",
  "session.items": "Conversation",
  "session.messageBox": "Message",
  "session.messageBox.placeholder": "Message {harness}",
  "session.send": "Send",
  "session.refused.itemIdInvalid": "Not sent: the message's id is not one a Client makes.",
  "session.refused.noHarness": "Not sent: no Harness is there to take the message.",
  "session.refused.sessionNotFound": "Not sent: the Host no longer has this Session.",
  "session.refused.itemIdTaken": "Not sent: the Session already holds a message with this id.",
} as const;

export type TextKey = keyof typeof english;

/** The interface's text for a key, with each `{name}` in it replaced by its value. */
export const text = (key: TextKey, values: Readonly<Record<string, string>> = {}): string =>
  english[key].replaceAll(/\{(\w+)\}/gu, (whole, name: string) => values[name] ?? whole);
