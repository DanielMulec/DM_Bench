import { SessionId } from "@dm-bench/core/shapes";
import { text } from "@dm-bench/core/texts";
import { expect } from "vite-plus/test";
import { commands } from "vite-plus/test/browser";
import type { FrameLocator } from "vite-plus/test/browser";

import { askHost, hostIdOf, queueByHost, savedSession, startSessions } from "./asking-the-host.ts";
import type { SavedSession } from "./asking-the-host.ts";
import { untilDeclared } from "./declarations.ts";
import type { HostOptions, RunningHost } from "./hosts.ts";
import { queueHeadIn } from "./queue-on-the-page.ts";
import {
  backgroundTaskStopped,
  fullAccessWrite,
  slashCommands,
  stoppedTurn,
} from "./recordings.ts";
import type { FileChanges } from "./repositories.ts";
import {
  allTurnsEnded,
  answerArriving,
  openTasksIn,
  requestWaiting,
  turnEnded,
  turnRunsAtItsToolCall,
} from "./saved-sessions.ts";
import { shell } from "./shell-state.ts";
import { startHost } from "./stand-in-shell.ts";
import {
  addressOf,
  app,
  buttonIn,
  messageBoxIn,
  modePicked,
  openProjectIn,
  openWindow,
  permissionModeIn,
  pickFolderIn,
  pickIn,
  sendButtonIn,
  sendIn,
  sessionIdIn,
  sidebarIn,
  site,
  stopButtonIn,
  rowIn,
} from "./window-page.ts";

export const sessionInWindow = async (options?: HostOptions, height?: number) => {
  const host = await startHost(options);
  const opened = openWindow("", height);
  shell.picks = [app];
  await pickFolderIn(opened.window);
  await expect.element(messageBoxIn(opened.window)).toBeVisible();
  const sessionId = () => sessionIdIn(opened.address());
  const playsARecording = options?.recording !== null && options?.harnessMissing !== true;
  if (playsARecording) {
    await setAsRecorded(host, sessionId(), opened.window, options?.recording);
  }
  return { host, ...opened, sessionId, playUntil: playUntilIn(host, sessionId) };
};

/** Sets a Session to the mode the recording was made in, as another Client sets it, so it plays. */
export const setAsRecorded = async (
  host: RunningHost,
  sessionId: SessionId,
  window: FrameLocator,
  recording?: string,
) => {
  const settings = await commands.recordedSettings(recording);
  const picksOnlyWhatIsDeclared = Object.keys(settings.picks).length > 0;
  if (picksOnlyWhatIsDeclared) {
    await untilDeclared(host, sessionId);
  }
  await askHost(host, (client) => client.ChangeSessionSettings({ sessionId, ...settings }));
  await expect
    .element(permissionModeIn(window))
    .toHaveAccessibleName(modePicked(settings.permissionMode));
};

export const playUntilIn =
  (host: RunningHost, sessionId: () => SessionId) =>
  async (
    done: (saved: SavedSession) => boolean,
    onStep: (saved: SavedSession) => Promise<void> = async () => {},
  ) => {
    for (;;) {
      const saved = await savedSession(host, sessionId());
      if (saved !== undefined && done(saved)) {
        return saved;
      }
      await commands.advanceClock(host.url, 100);
      const after = await savedSession(host, sessionId());
      if (after !== undefined) {
        await onStep(after);
      }
    }
  };

/**
 * A Session whose Turn runs on Full access at its tool call, with the Window set to Ask for
 * approval and "one more" in the box, ready to be sent.
 */
export const turnInAnotherModeThanTheBox = async () => {
  const opened = await sessionInWindow({ recording: fullAccessWrite });
  const [first = ""] = await commands.recordedMessages(fullAccessWrite);
  await sendIn(opened.window, first);
  await opened.playUntil(turnRunsAtItsToolCall);
  await pickIn(
    opened.window,
    permissionModeIn(opened.window),
    text("session.permissionMode.askForApproval"),
  );
  await messageBoxIn(opened.window).fill("one more");
  await expect
    .element(permissionModeIn(opened.window))
    .toHaveAccessibleName(modePicked("askForApproval"));
  await expect.element(sendButtonIn(opened.window)).toBeEnabled();
  return opened;
};

/** A Session whose Turn runs for as long as the journey does not move the clock. */
export const sessionAtWork = async (recording = "second-turn") => {
  const opened = await sessionInWindow({ recording });
  const [first = "", second = ""] = await commands.recordedMessages(recording);
  await sendIn(opened.window, first);
  await expect.element(stopButtonIn(opened.window)).toBeVisible();
  await opened.playUntil((saved) => saved.turns.length === 1);
  return { ...opened, second };
};

export const sessionWithSlashCommands = async () => {
  const opened = await sessionInWindow({ recording: slashCommands });
  const told = await untilDeclared(opened.host, opened.sessionId());
  const { harness } = await askHost(opened.host, (client) => client.DescribeHost());
  const harnessName = harness?.name ?? "";
  await expect
    .element(messageBoxIn(opened.window))
    .toHaveAttribute(
      "placeholder",
      text("session.messageBox.placeholderWithSlashCommands", { harness: harnessName }),
    );
  return { ...opened, told, harnessName };
};

export const twoSessionsInWindow = async (options?: HostOptions) => {
  const opened = await sessionInWindow(options);
  const inApp = opened.sessionId();
  shell.picks = [site];
  await sidebarIn(opened.window)
    .getByRole("button", { name: text("frame.pickFolder") })
    .click();
  await expect.element(openProjectIn(opened.window)).toHaveTextContent("site");
  const inSite = opened.sessionId();
  await setAsRecorded(opened.host, inSite, opened.window, options?.recording ?? undefined);
  return { ...opened, inApp, inSite };
};

export const turnChangingFiles = async (
  files: Readonly<Record<string, string>>,
  changes: FileChanges,
  { width = "100%", recording }: { readonly width?: string; readonly recording?: string } = {},
) => {
  const folder = await commands.makeRepository(files);
  const host = await startHost(recording === undefined ? {} : { recording });
  const [session] = await startSessions(host, [folder]);
  const sessionId = () => session?.id ?? SessionId.make("");
  const opened = openWindow(addressOf(await hostIdOf(host), sessionId()), 900, { width });
  await expect.element(messageBoxIn(opened.window)).toBeVisible();
  await setAsRecorded(host, sessionId(), opened.window, recording);
  await sendIn(opened.window, await commands.recordedMessage(recording));
  await expect.poll(() => commands.snapshotsIn(folder)).toBe(1);
  await commands.changeRepository(folder, changes);
  const playUntil = playUntilIn(host, sessionId);
  await playUntil((saved) => (saved.turns[0]?.changes ?? null) !== null);
  return { ...opened, folder, host, playUntil, sessionId };
};

/** Plays the recording of the stopped tasks through its two Turns; both commands run on. */
export const throughBothTurns = async (
  window: FrameLocator,
  playUntil: ReturnType<typeof playUntilIn>,
) => {
  const [first = "", second = ""] = await commands.recordedMessages(backgroundTaskStopped);
  await sendIn(window, first);
  await playUntil(requestWaiting);
  await buttonIn(window, "session.request.allow").click();
  await playUntil((saved) => turnEnded(saved) && openTasksIn(saved).length === 2);
  await sendIn(window, second);
  await playUntil((saved) => saved.turns.length === 2 && requestWaiting(saved));
  await buttonIn(window, "session.request.allow").click();
  return playUntil((saved) => saved.turns.length === 2 && allTurnsEnded(saved));
};

/**
 * A Session with a held queue and no Turn, once a Turn was stopped. The Harness answers `next` in a
 * Turn after it.
 */
export const sessionWithHeldQueue = async (queued: (next: string) => ReadonlyArray<string>) => {
  const { second: next, ...opened } = await sessionAtWork(stoppedTurn);
  await opened.playUntil(answerArriving);
  await queueByHost(opened.host, opened.sessionId(), queued(next));
  await stopButtonIn(opened.window).click();
  await opened.playUntil(turnEnded);
  await expect.element(queueHeadIn(opened.window, "paused")).toBeVisible();
  await expect.element(stopButtonIn(opened.window)).not.toBeInTheDocument();
  return { ...opened, next };
};

export type SessionAtTheHost = Pick<
  Awaited<ReturnType<typeof sessionAtWork>>,
  "host" | "sessionId"
>;

const queuedAtHost = async ({ host, sessionId }: SessionAtTheHost, message: string) => {
  const saved = await savedSession(host, sessionId());
  const queued = saved?.queue.messages.find((one) => one.text === message);
  return {
    sessionId: sessionId(),
    messageId: queued?.id ?? expect.fail(`Nothing is queued as ${message}`),
  };
};

/** Has another Client send the Queued Message now, as one that was taken meanwhile. */
export const takenMeanwhile = async (session: SessionAtTheHost, message: string) => {
  const queued = await queuedAtHost(session, message);
  await askHost(session.host, (client) => client.SendQueuedNow(queued));
};

export const removedMeanwhile = async (session: SessionAtTheHost, message: string) => {
  const queued = await queuedAtHost(session, message);
  await askHost(session.host, (client) => client.RemoveQueuedMessage(queued));
};

export const renamedByHost = async (
  host: RunningHost,
  all: (selector: string) => ReadonlyArray<Element>,
  sessionId: SessionId,
  title: string,
) => {
  await askHost(host, (client) => client.RenameSession({ sessionId, title }));
  await expect.poll(() => rowIn(all, sessionId)?.title).toBe(title);
};
