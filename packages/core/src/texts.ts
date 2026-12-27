/**
 * Every text of the interface, in English, behind the one function `text`, and the way the
 * interface says a date. No component holds a text of its own, so that a second language
 * changes no component.
 */
import { DateTime } from "effect";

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
  "problem.renameRefused.titleEmpty": "Not renamed: a Session's title cannot be empty.",
  "problem.renameRefused.sessionNotFound": "Not renamed: the Host no longer has this Session.",
  "problem.hostUnreachable": "DM Bench cannot reach its Host: {detail}",
  "frame.sidebar": "Projects and Sessions",
  "frame.newSessionIn": "New Session in {project}",
  "frame.untitled": "New Session",
  "frame.mark.working": "Working",
  "frame.mark.waitingForUser": "Waiting for you",
  "frame.mark.failed": "Failed",
  "frame.mark.finishedUnread": "Finished and unread",
  "frame.sessionMenu": "More for {session}",
  "frame.rename": "Rename",
  "frame.renameField": "Title of {session}",
  "frame.notifications": "Notifications",
  "frame.notifications.on": "System notifications are on.",
  "frame.notifications.off":
    "System notifications are off. The marks in the sidebar still show what happened.",
  "frame.delete": "Delete",
  "frame.deleteQuestion": "Delete “{session}”?",
  "frame.deleteForGood": "The Session is removed from DM Bench for good.",
  "frame.deleteHarnessFilesStay": "{harness}’s own conversation files stay as they are.",
  "frame.deleteHarnessFilesStayUnnamed": "The Harness’s own conversation files stay as they are.",
  "frame.deleteCancel": "Cancel",
  "frame.deleteConfirm": "Delete",
  "notification.finished": "Finished in {project}.",
  "notification.failed": "Failed in {project}.",
  "notification.waitingForUser": "Waiting for your answer in {project}.",
  "frame.noSessionOpen": "Pick a Session in the sidebar, or start a new one in a Project.",
  "frame.openProject": "Project",
  "frame.mainArea": "Session",
  "session.items": "Conversation",
  "session.messageBox": "Message",
  "session.messageBox.placeholder": "Message {harness}",
  "session.send": "Send",
  "session.stop": "Stop",
  "session.working": "Working…",
  "session.workedFor": "Worked for {duration}",
  "session.thinking": "Thinking",
  "session.thought": "Thought",
  "session.tool.running": "Running",
  "session.tool.failed": "Failed",
  "session.tool.refused": "Refused",
  "session.tool.unfinished": "Did not finish",
  "session.tool.noResult": "No result.",
  "session.subagent": "Subagent: {task}",
  "duration.seconds": "{seconds}s",
  "duration.minutes": "{minutes}m {seconds}s",
  "duration.hours": "{hours}h {minutes}m",
  "session.refused.itemIdInvalid": "Not sent: the message's id is not one a Client makes.",
  "session.refused.noHarness": "Not sent: no Harness is there to take the message.",
  "session.refused.sessionNotFound": "Not sent: the Host no longer has this Session.",
  "session.refused.requestOpen": "Not sent: a request waits for your answer in this Session.",
  "session.refused.turnRunning": "Not sent: a Turn is still running in this Session.",
  "session.refused.slashCommandWhileTurnRuns":
    "Not sent: a Slash Command is not sent into a running Turn. Send it when the Turn has ended.",
  "session.refused.itemIdTaken": "Not sent: the Session already holds a message with this id.",
  "session.notSent.unreachable":
    "Not sent: DM Bench cannot reach its Host. Send the message again when it is back.",
  "session.turnRunning": "A Turn is running. You can send your message when it has ended.",
  "session.slashCommandWhileTurnRuns":
    "A Turn is running. A message that starts with a Slash Command stays here until the Turn has ended.",
  "session.message.notTaken":
    "The Harness did not take this message before its Turn ended. Send it again to have it answered.",
  "session.notStopped.unreachable":
    "Not stopped: DM Bench cannot reach its Host. Stop the Turn again when it is back.",
  "session.permissionMode": "Permission Mode",
  "session.permissionMode.askForApproval": "Ask for approval",
  "session.permissionMode.acceptEdits": "Accept edits",
  "session.permissionMode.approveForMe": "Approve for me",
  "session.permissionMode.fullAccess": "Full access",
  "session.permissionMode.unsupported":
    "The picked Model does not report that it can run this Permission Mode.",
  "session.plan": "Plan",
  "session.model": "Model",
  "session.thinkingLevel": "Thinking level",
  "session.thinkingLevel.low": "Low",
  "session.thinkingLevel.medium": "Medium",
  "session.thinkingLevel.high": "High",
  "session.thinkingLevel.xhigh": "XHigh",
  "session.thinkingLevel.max": "Max",
  "session.option.default": "Default",
  "session.settings.turnRunning":
    "A Turn is running. The Model, the thinking level, the Permission Mode and Plan can be changed when it has ended.",
  "session.settingsRefused.sessionNotFound": "Not changed: the Host no longer has this Session.",
  "session.settingsRefused.turnRunning": "Not changed: a Turn is still running in this Session.",
  "session.settingsRefused.notDeclared": "Not changed: the Harness does not offer that choice.",
  "session.notChanged.unreachable":
    "Not changed: DM Bench cannot reach its Host. Change it again when it is back.",
  "session.request": "Request",
  "session.request.permission": "Allow {tool}?",
  "session.request.reason": "Reason: {reason}",
  "session.request.blockedPath": "Path: {path}",
  "session.request.allow": "Allow",
  "session.request.deny": "Deny",
  "session.request.words": "Words for the denial (optional)",
  "session.request.questions": "Questions: {headers}",
  "session.request.ownAnswer": "Your own answer to: {question}",
  "session.request.ownAnswerPlaceholder": "Or write your own answer",
  "session.request.sendAnswers": "Send answers",
  "session.request.previous": "Previous",
  "session.request.next": "Next",
  "session.request.plan": "Plan",
  "session.request.approvePlan": "Approve this plan?",
  "session.request.noPlan": "The Harness presented no plan text.",
  "session.request.planWords": "What to change in the plan (optional)",
  "session.request.approve": "Approve",
  "session.request.keepPlanning": "Keep planning",
  "session.request.approved": "Approved.",
  "session.request.keptPlanning": "Sent back to keep planning.",
  "session.request.keptPlanningWith": "Sent back to keep planning: {words}",
  "session.request.unanswerable":
    "No longer answerable: the Harness no longer waits for an answer.",
  "session.request.cancelled": "No longer answerable: DM Bench stopped before you answered.",
  "session.answerRefused.sessionNotFound": "Not answered: the Host no longer has this Session.",
  "session.answerRefused.requestNotFound": "Not answered: the Session holds no such request.",
  "session.answerRefused.requestNotOpen": "Not answered: the request is no longer open.",
  "session.answerRefused.answerNotOffered": "Not answered: the request does not offer that answer.",
  "session.answerRefused.noTurnWaiting": "Not answered: no Turn waits on the request any more.",
  "session.notAnswered.unreachable":
    "Not answered: DM Bench cannot reach its Host. Answer again when it is back.",
  "session.turn.failed": "The Turn failed.",
  "session.turn.failedWithoutWords": "The Turn failed, and the Harness gave no reason.",
  "session.turn.cut": "Cut off: DM Bench stopped while this Turn ran",
  "session.turn.stopped": "You stopped this Turn",
  "session.notice.harnessMissing":
    "DM Bench cannot find {harness} on the Host machine, so the Turn could not start. Install it there with this command in a terminal, then send your message again:",
  "session.notice.notSignedIn":
    "{harness} is not signed in, so the Turn could not run. Sign in with this command in a terminal, then send your message again:",
  "session.notice.usageLimit":
    "You have reached a usage limit of {harness}. It resets on {resetsAt}. Send your message again after that.",
  "session.notice.conversationGone":
    "{harness} no longer has the conversation of this Session, so this Session cannot go on. {harness} removes its conversations after the time its setting {setting} names. Start a new Session to go on; this one stays as it is.",
  "session.notice.newSession": "Start a new Session",
  // The words variant A of the session view's prototype added.
  "frame.mark.waitingForUser.badge": "needs you",
  "frame.dismiss": "Dismiss",
  "session.latest": "Latest",
  "session.workingFor": "Working for {duration}",
  "session.tool.waiting": "Waiting",
  "session.message.sentWhileWorking": "Sent while {harness} was working",
  "session.message.sentWhileWorkingUnnamed": "Sent while the Harness was working",
  "session.option.picked": "{option}: {value}",
  "session.option.defaultOf": "{option}: Default",
  "session.request.position": "{position} of {count}",
  "session.request.questionNumber": "Question {number} of {count}",
  "session.plan.showWhole": "Show the whole plan",
  "session.plan.showLess": "Show less",
  "session.copy": "Copy",
  "session.diff.showAll": "Show all {lines} lines",
  "session.diff.showLess": "Show less",
  "session.diff.everyOccurrence": "Replaces every occurrence in the file.",
  "session.copied": "Copied",
  "session.messageBox.placeholderWhileWorking": "Add something while {harness} works",
  "session.request.picked": "Picked:",
} as const;

export type TextKey = keyof typeof english;

/** The interface's text for a key, with each `{name}` in it replaced by its value. */
export const text = (key: TextKey, values: Readonly<Record<string, string>> = {}): string =>
  english[key].replaceAll(/\{(\w+)\}/gu, (whole, name: string) => values[name] ?? whole);

/**
 * A moment as the interface says it: its date and its time of day, in the Window's time
 * zone, such as "December 27, 2026 at 3:00 PM".
 */
export const dateAndTime = (at: DateTime.DateTime): string =>
  DateTime.formatLocal(at, { locale: "en", dateStyle: "long", timeStyle: "short" });
