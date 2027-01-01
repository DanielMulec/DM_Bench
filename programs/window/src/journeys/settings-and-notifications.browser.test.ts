import { Allow, SessionItemId } from "@dm-bench/core/shapes";
import type { SessionId } from "@dm-bench/core/shapes";
import { text } from "@dm-bench/core/texts";
import { DateTime, Option, Stream } from "effect";
import { describe, expect, it } from "vite-plus/test";
import { commands, userEvent } from "vite-plus/test/browser";
import type { FrameLocator, Locator } from "vite-plus/test/browser";

import {
  askHost,
  hostIdOf,
  listOf,
  savedSession,
  sessionsOf,
  startSessions,
  titleAtHost,
} from "../../test-support/asking-the-host.ts";
import type { SavedSession } from "../../test-support/asking-the-host.ts";
import type { RunningHost } from "../../test-support/hosts.ts";
import {
  continuedTurn,
  permissionAllowed,
  stoppedTurn,
  subagentRequests,
} from "../../test-support/recordings.ts";
import {
  allTurnsEnded,
  answerArriving,
  itsCommandRuns,
  openTasksIn,
  requestWaiting,
  requestsIn,
  turnEnded,
} from "../../test-support/saved-sessions.ts";
import {
  renamedByHost,
  playUntilIn,
  sessionInWindow,
  sessionWithSlashCommands,
  twoSessionsInWindow,
} from "../../test-support/sessions-in-window.ts";
import { shell } from "../../test-support/shell-state.ts";
import { clickNotification, setInFront, startHost } from "../../test-support/stand-in-shell.ts";
import {
  addressOf,
  app,
  buttonIn,
  expectSwitchShows,
  markOfProject,
  marksOf,
  menuRowsIn,
  messageBoxIn,
  newSessionIn,
  notificationsSwitchIn,
  openProjectIn,
  openSettingsIn,
  openWindow,
  regionIn,
  rowOfProject,
  scrollListTo,
  scrollRangeOf,
  sendIn,
  sessionIdIn,
  settingsPageIn,
  sidebarIn,
  sidebarOf,
  site,
  slashMenuIn,
  stopButtonIn,
  switchTo,
} from "../../test-support/window-page.ts";

const seenAfterEnd = async (host: RunningHost, sessionId: SessionId) => {
  const row = (await listOf(host))
    .flatMap((project) => project.sessions)
    .find((candidate) => candidate.id === sessionId);
  return (
    row?.turnEnd !== null &&
    row?.turnEnd !== undefined &&
    row.lastSeen !== null &&
    DateTime.toEpochMillis(row.lastSeen) >= DateTime.toEpochMillis(row.turnEnd.at)
  );
};

const shownMark = (mark: "failed" | "finishedUnread") => {
  const said = text(mark === "failed" ? "frame.mark.failed" : "frame.mark.finishedUnread");
  return [mark, said, said];
};

describe("the marks finished and unread and failed", () => {
  it("marks the row of a Session that is not open Finished and unread when its Turn ends; opening it in a Window that is in front removes the mark, which stays gone after a reload and after the Host was stopped and started again", async () => {
    const { all, host, inSite, reload, window } = await twoSessionsInWindow();
    await sendIn(window, await commands.recordedMessage());
    await switchTo(window, "app");

    await playUntilIn(host, () => inSite)(turnEnded);

    await expect.element(markOfProject(window, "site", "frame.mark.finishedUnread")).toBeVisible();
    expect(marksOf(all)).toEqual({ [inSite]: shownMark("finishedUnread") });
    expect(await seenAfterEnd(host, inSite)).toBe(false);
    await switchTo(window, "site");
    await expect.poll(() => marksOf(all)).toEqual({});
    await expect.poll(() => seenAfterEnd(host, inSite)).toBe(true);
    setInFront(false);
    await reload();
    await expect.poll(() => sidebarOf(all).flatMap((project) => project.sessions)).toHaveLength(2);
    expect(marksOf(all)).toEqual({});
    await commands.stopHost(host.url);
    const back = await startHost({
      dataFolder: host.dataFolder,
      port: host.port,
      access: host.access,
    });
    const [inAppProject] = await listOf(back);
    if (inAppProject === undefined) {
      throw new Error("The Host lost the Project for app.");
    }
    const meanwhile = await askHost(back, (client) =>
      client.StartSession({ projectId: inAppProject.project.id }),
    );
    await expect
      .poll(() => sidebarOf(all).flatMap((listed) => listed.sessions))
      .toContain(meanwhile.id);
    expect(marksOf(all)).toEqual({});
  });

  it("marks the open Session's row when its Turn ends while the Window is not in front, and the mark goes when the Window comes to the front", async () => {
    const { all, host, playUntil, sessionId, window } = await sessionInWindow();
    await sendIn(window, await commands.recordedMessage());
    setInFront(false);

    await playUntil(turnEnded);

    await expect.poll(() => marksOf(all)).toEqual({ [sessionId()]: shownMark("finishedUnread") });
    expect(await seenAfterEnd(host, sessionId())).toBe(false);
    setInFront(true);
    await expect.poll(() => marksOf(all)).toEqual({});
    await expect.poll(() => seenAfterEnd(host, sessionId())).toBe(true);
  });

  it("leaves no mark when a Turn ends in the open Session while the Window is in front", async () => {
    const { all, host, playUntil, sessionId, watchMarks, window } = await sessionInWindow();
    const shown = watchMarks();
    await sendIn(window, await commands.recordedMessage());

    await playUntil(turnEnded);

    await expect.poll(() => seenAfterEnd(host, sessionId())).toBe(true);
    await expect.poll(() => marksOf(all)).toEqual({});
    expect([...shown]).toEqual(["working"]);
  });

  it("marks the row of a Session that is not open Failed when its Turn failed, and the mark goes once the Session was seen", async () => {
    const { all, host, inSite, window } = await twoSessionsInWindow({ recording: "failing-turn" });
    await sendIn(window, await commands.recordedMessage("failing-turn"));
    await switchTo(window, "app");

    const failed = await playUntilIn(host, () => inSite)(turnEnded);

    expect(failed.turns[0]?.end?.reason).toBe("failed");
    await expect.element(markOfProject(window, "site", "frame.mark.failed")).toBeVisible();
    expect(marksOf(all)).toEqual({ [inSite]: shownMark("failed") });
    await switchTo(window, "site");
    await expect.poll(() => marksOf(all)).toEqual({});
    await expect.poll(() => seenAfterEnd(host, inSite)).toBe(true);
  });

  it("shows Failed on the row of a Session whose Turn the Host's stop cut, once the Host was started again, until the Session was seen", async () => {
    const { all, host, inSite, window } = await twoSessionsInWindow();
    await askHost(host, (client) => client.ChangeBenchSettings({ continueCutTurns: false }));
    await sendIn(window, await commands.recordedMessage());
    await switchTo(window, "app");
    await playUntilIn(host, () => inSite)(answerArriving);

    await commands.stopHost(host.url);
    const back = await startHost({
      dataFolder: host.dataFolder,
      port: host.port,
      access: host.access,
      clockAt: 60_000,
    });

    await expect
      .element(markOfProject(window, "site", "frame.mark.failed"), { timeout: 10_000 })
      .toBeVisible();
    expect(marksOf(all)).toEqual({ [inSite]: shownMark("failed") });
    expect((await savedSession(back, inSite))?.turns[0]?.end?.reason).toBe("hostStopped");
    await switchTo(window, "site");
    await expect.poll(() => marksOf(all)).toEqual({});
    await expect.poll(() => seenAfterEnd(back, inSite)).toBe(true);
  });

  it("leaves no mark after a Stop, also when the Session was not open when its stopped Turn ended", async () => {
    const { all, host, inSite, watchMarks, window } = await twoSessionsInWindow({
      recording: stoppedTurn,
    });
    const [task = ""] = await commands.recordedMessages(stoppedTurn);
    await sendIn(window, task);
    await playUntilIn(host, () => inSite)(answerArriving);
    await stopButtonIn(window).click();
    await switchTo(window, "app");
    const shown = watchMarks();

    const stopped = await playUntilIn(host, () => inSite)(turnEnded);

    expect(stopped.turns[0]?.end?.reason).toBe("interrupted");
    await expect.poll(() => marksOf(all)).toEqual({});
    expect(await seenAfterEnd(host, inSite)).toBe(false);
    expect([...shown].filter((mark) => mark !== "working")).toEqual([]);
  });

  it("shows the first mark that applies: Working, and not Failed, while a new Turn runs in a Session whose failed Turn was not seen, and Failed again once that Turn failed too", async () => {
    const { all, host, inSite, window } = await twoSessionsInWindow({ recording: "failing-turn" });
    const message = await commands.recordedMessage("failing-turn");
    await sendIn(window, message);
    await switchTo(window, "app");
    await playUntilIn(host, () => inSite)(turnEnded);
    await expect.element(markOfProject(window, "site", "frame.mark.failed")).toBeVisible();

    await askHost(host, (client) =>
      client.SendMessage({
        sessionId: inSite,
        itemId: SessionItemId.make(crypto.randomUUID()),
        text: message,
      }),
    );

    await expect.element(markOfProject(window, "site", "frame.mark.working")).toBeVisible();
    await expect
      .element(markOfProject(window, "site", "frame.mark.failed"))
      .not.toBeInTheDocument();
    expect(marksOf(all)).toEqual({
      [inSite]: ["working", text("frame.mark.working"), text("frame.mark.working")],
    });
    await playUntilIn(host, () => inSite)(allTurnsEnded);
    await expect.element(markOfProject(window, "site", "frame.mark.failed")).toBeVisible();
  });
});

const notificationsAsked = () => shell.notifications.map(({ body, title }) => ({ title, body }));

const notificationOf = async (
  host: RunningHost,
  sessionId: SessionId,
  what: "notification.finished" | "notification.failed" | "notification.waitingForUser",
  project: string,
) => ({ title: await titleAtHost(host, sessionId), body: text(what, { project }) });

const finishedAs = (title: string) => ({
  title,
  body: text("notification.finished", { project: "app" }),
});

const turnElsewhere = async (
  host: RunningHost,
  folder: string,
  until: (saved: SavedSession) => boolean = turnEnded,
) => {
  const [started] = await startSessions(host, [folder]);
  if (started === undefined) {
    throw new Error("The Host started no Session.");
  }
  const settings = await commands.recordedSettings();
  await askHost(host, (client) =>
    client.ChangeSessionSettings({ sessionId: started.id, ...settings }),
  );
  const message = await commands.recordedMessage();
  await askHost(host, (client) =>
    client.SendMessage({
      sessionId: started.id,
      itemId: SessionItemId.make(crypto.randomUUID()),
      text: message,
    }),
  );
  await playUntilIn(host, () => started.id)(until);
  return started.id;
};

describe("system notifications", () => {
  it("asks the Shell's channel for one notification when a Turn of a Session that is not open completes while the Window is not in front: the Session's title, and that it finished in the Project's folder; a click on it opens that Session", async () => {
    const { address, host, inSite, window } = await twoSessionsInWindow();
    await sendIn(window, await commands.recordedMessage());
    await switchTo(window, "app");
    setInFront(false);

    await playUntilIn(host, () => inSite)(turnEnded);

    await expect
      .poll(notificationsAsked)
      .toEqual([await notificationOf(host, inSite, "notification.finished", "site")]);
    const [asked] = shell.notifications;
    if (asked === undefined) {
      throw new Error("The page asked for no notification.");
    }
    clickNotification(asked);
    await expect.element(openProjectIn(window)).toHaveTextContent("site");
    expect(sessionIdIn(address())).toBe(inSite);
    expect(shell.notifications).toHaveLength(1);
  });

  it("asks for one that says the Turn failed when the open Session's Turn fails while the Window is not in front", async () => {
    const { host, playUntil, sessionId, window } = await sessionInWindow({
      recording: "failing-turn",
    });
    await sendIn(window, await commands.recordedMessage("failing-turn"));
    setInFront(false);

    const failed = await playUntil(turnEnded);

    expect(failed.turns[0]?.end?.reason).toBe("failed");
    await expect
      .poll(notificationsAsked)
      .toEqual([await notificationOf(host, sessionId(), "notification.failed", "app")]);
  });

  it("asks for one when a Turn that goes on after a restart completes while the Window is not in front, and for none for the one that was cut", async () => {
    const { host, playUntil, sessionId, window } = await sessionInWindow({
      recording: continuedTurn,
    });
    await sendIn(window, await commands.recordedMessage(continuedTurn));
    await playUntil(itsCommandRuns);
    setInFront(false);

    await commands.stopHostMovingClock(host.url);
    const back = await startHost({
      dataFolder: host.dataFolder,
      port: host.port,
      access: host.access,
      recording: continuedTurn,
      clockAt: 60_000,
    });
    await expect
      .element(regionIn(window).getByText(text("session.turn.cut")), { timeout: 10_000 })
      .toBeVisible();
    await playUntilIn(back, sessionId)((saved) => saved.turns.length === 2 && allTurnsEnded(saved));

    await expect
      .poll(notificationsAsked)
      .toEqual([await notificationOf(back, sessionId(), "notification.finished", "app")]);
  });

  it("asks for one for each Harness Request that becomes the oldest open one, saying that the Session waits for the user's answer, and never twice for the same request", async () => {
    const { all, host, playUntil, sessionId, window } = await sessionInWindow({
      recording: subagentRequests,
    });
    setInFront(false);
    await sendIn(window, await commands.recordedMessage(subagentRequests));
    await playUntil(
      (saved) => requestsIn(saved).filter((item) => item.closing === null).length === 2,
    );
    const waiting = await notificationOf(host, sessionId(), "notification.waitingForUser", "app");
    await expect.poll(notificationsAsked).toEqual([waiting]);

    await renamedByHost(host, all, sessionId(), "Two files");
    await buttonIn(window, "session.request.allow").click();
    await expect.poll(notificationsAsked).toEqual([waiting, { ...waiting, title: "Two files" }]);
    await buttonIn(window, "session.request.allow").click();
    await playUntil(turnEnded);

    await expect
      .poll(notificationsAsked)
      .toEqual([
        waiting,
        { ...waiting, title: "Two files" },
        await notificationOf(host, sessionId(), "notification.finished", "app"),
      ]);
  });

  it("asks for one while no Session is open, and a click on it opens that Session", async () => {
    const host = await startHost();
    await askHost(host, (client) => client.ProjectForFolder({ folder: app }));
    const { address, window } = openWindow();
    await expect.element(window.getByText(text("frame.noSessionOpen"))).toBeVisible();
    setInFront(false);

    const ended = await turnElsewhere(host, app);

    await expect
      .poll(notificationsAsked)
      .toEqual([await notificationOf(host, ended, "notification.finished", "app")]);
    const [asked] = shell.notifications;
    if (asked === undefined) {
      throw new Error("The page asked for no notification.");
    }
    clickNotification(asked);
    await expect.element(openProjectIn(window)).toHaveTextContent("app");
    expect(sessionIdIn(address())).toBe(ended);
  });

  it("asks for nothing while the Window is visible and in front, whichever Session it shows", async () => {
    const { all, host, inApp, inSite, window } = await twoSessionsInWindow();
    const message = await commands.recordedMessage();
    await sendIn(window, message);
    await switchTo(window, "app");
    await sendIn(window, message);

    await playUntilIn(host, () => inSite)(turnEnded);
    await playUntilIn(host, () => inApp)(turnEnded);
    await expect.poll(() => marksOf(all)).toEqual({ [inSite]: shownMark("finishedUnread") });
    setInFront(false);
    const ended = await turnElsewhere(host, site);

    await expect
      .poll(notificationsAsked)
      .toEqual([await notificationOf(host, ended, "notification.finished", "site")]);
  });

  it("asks for nothing that waited while the Shell was still showing another, once the Window has come to the front", async () => {
    const { all, host, inApp, inSite, window } = await twoSessionsInWindow();
    const message = await commands.recordedMessage();
    await sendIn(window, message);
    await switchTo(window, "app");
    await sendIn(window, message);
    setInFront(false);
    const held = Promise.withResolvers<void>();
    shell.showing = held.promise;

    await playUntilIn(host, () => inSite)(turnEnded);
    const first = await notificationOf(host, inSite, "notification.finished", "site");
    await expect.poll(notificationsAsked).toEqual([first]);
    await playUntilIn(host, () => inApp)(turnEnded);
    await expect
      .poll(() => marksOf(all))
      .toEqual({
        [inSite]: shownMark("finishedUnread"),
        [inApp]: shownMark("finishedUnread"),
      });
    setInFront(true);
    await expect.poll(() => seenAfterEnd(host, inApp)).toBe(true);
    shell.showing = Promise.resolve();
    held.resolve();
    await hostIdOf(host);
    setInFront(false);
    const ended = await turnElsewhere(host, app);

    await expect
      .poll(notificationsAsked)
      .toEqual([first, await notificationOf(host, ended, "notification.finished", "app")]);
  });

  it("asks for nothing while a subagent runs on after its Turn, for one once it is stopped, and after the Turn its end starts for the next only once the watch and the workflow run have ended too", async () => {
    const recording = "background-tasks-of-each-kind-stopped";
    const { all, host, playUntil, sessionId, window } = await sessionInWindow({ recording });
    setInFront(false);
    await sendIn(window, (await commands.recordedMessages(recording))[0] ?? "");
    const ended = await playUntil((saved) => turnEnded(saved) && openTasksIn(saved).length === 3);
    const stopTask = (kind: "subagent" | "watch" | "workflowRun") =>
      askHost(host, (client) =>
        client.StopBackgroundTask({
          sessionId: sessionId(),
          itemId:
            openTasksIn(ended).find(
              ({ content }) => content._tag === "BackgroundTask" && content.kind === kind,
            )?.id ?? expect.fail(`No ${kind} runs.`),
        }),
      );
    const askedOnceTheRenameArrived = async (title: string) => {
      await renamedByHost(host, all, sessionId(), title);
      return notificationsAsked();
    };
    expect(await askedOnceTheRenameArrived("Three run")).toEqual([]);
    await stopTask("subagent");
    await playUntil((saved) => saved.turns.length === 2 && allTurnsEnded(saved));
    await expect.poll(notificationsAsked).toEqual([finishedAs("Three run")]);
    expect(await askedOnceTheRenameArrived("Two run")).toEqual([finishedAs("Three run")]);
    await stopTask("watch");
    await playUntil((saved) => openTasksIn(saved).length === 1);
    expect(await askedOnceTheRenameArrived("One runs")).toEqual([finishedAs("Three run")]);
    await stopTask("workflowRun");
    await playUntil((saved) => openTasksIn(saved).length === 0);

    await expect
      .poll(notificationsAsked)
      .toEqual([finishedAs("Three run"), finishedAs("One runs")]);
  });

  it("asks for none for a Wake Turn whose end was still held as its next Turn began, and for one for each other", async () => {
    const recording = "background-watch-and-commands";
    const { all, host, playUntil, sessionId, window } = await sessionInWindow({ recording });
    setInFront(false);
    await sendIn(window, await commands.recordedMessage(recording));
    const endedAs = async (turns: number, title: string) => {
      await playUntil((saved) => saved.turns.length === turns && allTurnsEnded(saved));
      await renamedByHost(host, all, sessionId(), title);
    };

    await endedAs(1, "The user's Turn ended");
    await expect.poll(notificationsAsked).toHaveLength(1);
    await endedAs(2, "The watch's Turn ended");
    expect(notificationsAsked()).toHaveLength(1);
    await endedAs(3, "The first command's Turn ended");
    await endedAs(4, "The second command's Turn ended");

    await expect
      .poll(() =>
        notificationsAsked()
          .map(({ title }) => title)
          .slice(1),
      )
      .toEqual(["The watch's Turn ended", "The first command's Turn ended"]);
  });

  it("asks for nothing for a Turn the user stopped", async () => {
    const { host, playUntil, sessionId, window } = await sessionInWindow({
      recording: stoppedTurn,
    });
    const [task = "", next = ""] = await commands.recordedMessages(stoppedTurn);
    setInFront(false);
    await sendIn(window, task);
    await playUntil(answerArriving);

    await stopButtonIn(window).click();
    const stopped = await playUntil(turnEnded);
    await sendIn(window, next);
    await playUntil((saved) => saved.turns.length === 2 && allTurnsEnded(saved));

    expect(stopped.turns[0]?.end?.reason).toBe("interrupted");
    await expect
      .poll(notificationsAsked)
      .toEqual([await notificationOf(host, sessionId(), "notification.finished", "app")]);
  });

  it("asks for nothing for a list that arrives whole: at connect, and after a lost connection for a Turn DM Bench's stop cut and one that ended meanwhile", async () => {
    const host = await startHost();
    await askHost(host, (client) => client.ChangeBenchSettings({ continueCutTurns: false }));
    const endedBefore = await turnElsewhere(host, app);
    setInFront(false);
    const { all, window } = openWindow();
    await expect.element(rowOfProject(window, "app")).toBeVisible();
    const cut = await turnElsewhere(host, site, answerArriving);

    await commands.stopHost(host.url);
    const meanwhile = await commands.startHost({ dataFolder: host.dataFolder, clockAt: 60_000 });
    const endedMeanwhile = await turnElsewhere(meanwhile, app);
    await commands.stopHost(meanwhile.url);
    const back = await startHost({
      dataFolder: host.dataFolder,
      port: host.port,
      access: host.access,
      clockAt: 120_000,
    });
    await expect
      .poll(() => sidebarOf(all).flatMap((project) => project.sessions))
      .toContain(endedMeanwhile);
    const ended = await turnElsewhere(back, site);

    expect((await savedSession(back, cut))?.turns[0]?.end?.reason).toBe("hostStopped");
    await expect
      .poll(() => marksOf(all))
      .toEqual({
        [endedBefore]: shownMark("finishedUnread"),
        [cut]: shownMark("failed"),
        [endedMeanwhile]: shownMark("finishedUnread"),
        [ended]: shownMark("finishedUnread"),
      });
    await expect
      .poll(notificationsAsked)
      .toEqual([await notificationOf(back, ended, "notification.finished", "site")]);
  });
});

const closeSettingsIn = async (window: FrameLocator) => {
  await window.getByRole("button", { name: text("settings.close") }).click();
  await expect.element(window.getByRole("main", { name: text("frame.mainArea") })).toBeVisible();
};

const notificationsAtHost = async (host: RunningHost) => {
  const head = await askHost(host, (client) => client.OpenBenchSettings().pipe(Stream.runHead));
  return head._tag === "Some" ? head.value.notifications : undefined;
};

const switchedByHost = (host: RunningHost, notifications: boolean) =>
  askHost(host, (client) => client.ChangeBenchSettings({ notifications }));

const switchNotificationsIn = async (window: FrameLocator, on: boolean) => {
  await openSettingsIn(window);
  await notificationsSwitchIn(window).click();
  await expectSwitchShows(window, on);
  await closeSettingsIn(window);
};

describe("the switch for notifications", () => {
  it("sits on the Settings page, on at first; it shows what the Host reports, also from another Client, and what was set after a reload and after the Host was stopped and started again", async () => {
    const host = await startHost();
    await startSessions(host, [app]);
    const { reload, window } = openWindow();

    await openSettingsIn(window);
    await expectSwitchShows(window, true);
    await notificationsSwitchIn(window).click();
    await expectSwitchShows(window, false);
    expect(await notificationsAtHost(host)).toBe(false);
    expect(shell.benchChanges).toEqual([{ notifications: false }]);
    await switchedByHost(host, true);
    await expectSwitchShows(window, true);
    await switchedByHost(host, false);
    await expectSwitchShows(window, false);
    await reload();
    await openSettingsIn(window);
    await expectSwitchShows(window, false);

    await commands.stopHost(host.url);
    const back = await startHost({
      dataFolder: host.dataFolder,
      port: host.port,
      access: host.access,
    });
    await reload();
    await openSettingsIn(window);
    await expectSwitchShows(window, false);
    expect(await notificationsAtHost(back)).toBe(false);
    await commands.stopHost(back.url);
    const again = await startHost({
      dataFolder: host.dataFolder,
      port: host.port,
      access: host.access,
    });
    await switchedByHost(again, true);
    await expect.element(notificationsSwitchIn(window), { timeout: 10_000 }).toBeChecked();
    await expectSwitchShows(window, true);
  });

  it("while off, asks the Shell's channel for no notification when a Turn ends or a Harness Request opens while the Window is not in front, and the marks still show; switched on again, the next ones are asked for", async () => {
    const { host, inApp, inSite, window } = await twoSessionsInWindow({
      recording: permissionAllowed,
    });
    const message = await commands.recordedMessage(permissionAllowed);
    await switchNotificationsIn(window, false);
    await sendIn(window, message);
    await switchTo(window, "app");
    setInFront(false);

    const waiting = await playUntilIn(host, () => inSite)(requestWaiting);
    await expect.element(markOfProject(window, "site", "frame.mark.waitingForUser")).toBeVisible();
    await askHost(host, (client) =>
      client.AnswerRequest({
        sessionId: inSite,
        itemId: requestsIn(waiting)[0]?.id ?? SessionItemId.make(""),
        answer: new Allow(),
      }),
    );
    const finished = await playUntilIn(host, () => inSite)(turnEnded);
    await expect.element(markOfProject(window, "site", "frame.mark.finishedUnread")).toBeVisible();
    expect(finished.turns[0]?.end?.reason).toBe("completed");

    await switchNotificationsIn(window, true);
    await sendIn(window, message);
    await playUntilIn(host, () => inApp)(requestWaiting);
    await buttonIn(window, "session.request.allow").click();
    await playUntilIn(host, () => inApp)(turnEnded);

    await expect
      .poll(notificationsAsked)
      .toEqual([
        await notificationOf(host, inApp, "notification.waitingForUser", "app"),
        await notificationOf(host, inApp, "notification.finished", "app"),
      ]);
  });

  it("asks for nothing that waited while the Shell was still showing another and notifications were switched off, also once they are on again", async () => {
    const { all, host, inApp, inSite, window } = await twoSessionsInWindow();
    const message = await commands.recordedMessage();
    await sendIn(window, message);
    await switchTo(window, "app");
    await sendIn(window, message);
    setInFront(false);
    const held = Promise.withResolvers<void>();
    shell.showing = held.promise;

    await playUntilIn(host, () => inSite)(turnEnded);
    const first = await notificationOf(host, inSite, "notification.finished", "site");
    await expect.poll(notificationsAsked).toEqual([first]);
    await playUntilIn(host, () => inApp)(turnEnded);
    await renamedByHost(host, all, inApp, "After the end");
    await switchNotificationsIn(window, false);
    await switchNotificationsIn(window, true);
    shell.showing = Promise.resolve();
    held.resolve();
    const ended = await turnElsewhere(host, app);

    await expect
      .poll(notificationsAsked)
      .toEqual([first, await notificationOf(host, ended, "notification.finished", "app")]);
  });

  it("while off, asks for none when a Turn fails, and the mark Failed still shows; on again, the next failed Turn asks for one", async () => {
    const { host, playUntil, sessionId, window } = await sessionInWindow({
      recording: "failing-turn",
    });
    const message = await commands.recordedMessage("failing-turn");
    await switchNotificationsIn(window, false);
    setInFront(false);

    await sendIn(window, message);
    const failed = await playUntil(turnEnded);
    await expect.element(markOfProject(window, "app", "frame.mark.failed")).toBeVisible();
    await switchNotificationsIn(window, true);
    await sendIn(window, message);
    await playUntil((saved) => saved.turns.length === 2 && allTurnsEnded(saved));

    expect(failed.turns[0]?.end?.reason).toBe("failed");
    await expect
      .poll(notificationsAsked)
      .toEqual([await notificationOf(host, sessionId(), "notification.failed", "app")]);
  });

  it("asks for none after a lost connection when another Client switched notifications off meanwhile, and the switch shows them off", async () => {
    const host = await startHost();
    await askHost(host, (client) => client.ProjectForFolder({ folder: app }));
    const { window } = openWindow();
    await openSettingsIn(window);
    await expectSwitchShows(window, true);
    setInFront(false);

    await commands.stopHost(host.url);
    const meanwhile = await commands.startHost({ dataFolder: host.dataFolder, clockAt: 60_000 });
    await switchedByHost(meanwhile, false);
    await commands.stopHost(meanwhile.url);
    const back = await startHost({
      dataFolder: host.dataFolder,
      port: host.port,
      access: host.access,
      clockAt: 120_000,
    });
    await expect.element(notificationsSwitchIn(window), { timeout: 10_000 }).not.toBeChecked();
    await turnElsewhere(back, app);
    await switchedByHost(back, true);
    await expectSwitchShows(window, true);
    const ended = await turnElsewhere(back, site);

    await expect
      .poll(notificationsAsked)
      .toEqual([await notificationOf(back, ended, "notification.finished", "site")]);
  });

  it("a change that does not reach the Host leaves the switch as it was, and the frame says why", async () => {
    const host = await startHost();
    await startSessions(host, [app]);
    const { window } = openWindow();
    await openSettingsIn(window);
    await expectSwitchShows(window, true);

    await commands.stopHost(host.url);
    await notificationsSwitchIn(window).click();

    await expect
      .element(window.getByRole("alert"))
      .toHaveTextContent(text("problem.hostUnreachable"));
    await expectSwitchShows(window, true);
  });
});

const projectTrustSwitchIn = (
  window: FrameLocator,
  title: "frame.settings" | "frame.projectSettings" = "frame.settings",
) => settingsPageIn(window, title).getByRole("switch", { name: text("settings.projectTrust") });

const projectMenuIn = (window: FrameLocator, project: string) =>
  sidebarIn(window).getByRole("button", { name: text("frame.projectMenu", { project }) });

const openProjectSettingsIn = async (window: FrameLocator, project: string) => {
  await projectMenuIn(window, project).click();
  await window
    .getByRole("menu", { name: text("frame.projectMenu", { project }) })
    .getByRole("menuitem", { name: text("frame.projectSettings") })
    .click();
  await expect.element(settingsPageIn(window, "frame.projectSettings")).toBeVisible();
};

const projectTrustAtHost = async (host: RunningHost) => {
  const head = await askHost(host, (client) => client.OpenBenchSettings().pipe(Stream.runHead));
  return head._tag === "Some" ? head.value.projectTrust : undefined;
};

const projectsTrustAtHost = async (host: RunningHost) =>
  (await listOf(host)).map(({ project }) => [project.folder, project.projectTrust]);

const projectIdOf = async (host: RunningHost, folder: string) =>
  (await askHost(host, (client) => client.ProjectForFolder({ folder }))).id;

const expectOn = async (shown: Locator, on: boolean) => {
  if (on) {
    await expect.element(shown).toBeChecked();
  } else {
    await expect.element(shown).not.toBeChecked();
  }
};

const idleTimeIn = (window: FrameLocator) =>
  settingsPageIn(window).getByRole("combobox", { name: text("settings.idleTime") });

const idleTimeTexts = [
  "settings.idleTime.15",
  "settings.idleTime.30",
  "settings.idleTime.60",
  "settings.idleTime.120",
  "settings.idleTime.240",
  "settings.idleTime.480",
  "settings.idleTime.1440",
  "settings.idleTime.never",
] as const;

const idleTimeAtHost = async (host: RunningHost) => {
  const head = await askHost(host, (client) => client.OpenBenchSettings().pipe(Stream.runHead));
  return head._tag === "Some" ? head.value.idleTime : undefined;
};

const continueCutTurnsAtHost = async (of: RunningHost) =>
  (await askHost(of, (client) => client.OpenBenchSettings().pipe(Stream.runHead))).pipe(
    Option.map(({ continueCutTurns }) => continueCutTurns),
    Option.getOrUndefined,
  );

const loginShellEnvironmentAtHost = async (of: RunningHost) =>
  (await askHost(of, (client) => client.OpenBenchSettings().pipe(Stream.runHead))).pipe(
    Option.map(({ loginShellEnvironment }) => loginShellEnvironment),
    Option.getOrUndefined,
  );

describe("the Settings page", () => {
  it("opens with the gear at the foot of the sidebar in the main area, beside the sidebar; its own control leaves it, and so does a click on a Session, the open one too; the foot holds no switch, and a reload does not keep it open", async () => {
    const host = await startHost();
    const [first] = await startSessions(host, [app, site]);
    const { address, reload, window } = openWindow(
      addressOf(await hostIdOf(host), first?.id ?? ""),
    );
    await expect.element(openProjectIn(window)).toHaveTextContent("app");
    await expect.poll(() => sidebarIn(window).getByRole("switch").query()).toBeNull();

    await openSettingsIn(window);
    await expect.element(sidebarIn(window)).toBeVisible();
    await expect.poll(() => messageBoxIn(window).query()).toBeNull();
    await expect.element(notificationsSwitchIn(window)).toBeVisible();
    await expect
      .element(projectTrustSwitchIn(window))
      .toHaveAccessibleDescription(text("settings.projectTrust.about"));
    await closeSettingsIn(window);
    await expect.element(openProjectIn(window)).toHaveTextContent("app");

    await openSettingsIn(window);
    await rowOfProject(window, "site").click();
    await expect.element(openProjectIn(window)).toHaveTextContent("site");
    await expect.poll(() => settingsPageIn(window).query()).toBeNull();
    await openSettingsIn(window);
    await rowOfProject(window, "site").click();
    await expect.element(openProjectIn(window)).toHaveTextContent("site");
    await expect.poll(() => settingsPageIn(window).query()).toBeNull();

    await openSettingsIn(window);
    const shownAt = address();
    await reload();
    await expect.element(openProjectIn(window)).toHaveTextContent("site");
    await expect.poll(() => settingsPageIn(window).query()).toBeNull();
    expect(address()).toBe(shownAt);
  });

  it("switches Project Trust for all Projects off and on, as the Host reports it, also from another Client, and shows it as it was after a reload", async () => {
    const host = await startHost();
    await startSessions(host, [app]);
    const { reload, window } = openWindow();
    await openSettingsIn(window);
    await expectOn(projectTrustSwitchIn(window), true);

    await projectTrustSwitchIn(window).click();
    await expectOn(projectTrustSwitchIn(window), false);
    await expect.poll(() => projectTrustAtHost(host)).toBe(false);
    await expectSwitchShows(window, true);
    await reload();
    await openSettingsIn(window);
    await expectOn(projectTrustSwitchIn(window), false);
    await projectTrustSwitchIn(window).click();
    await expectOn(projectTrustSwitchIn(window), true);
    await expect.poll(() => projectTrustAtHost(host)).toBe(true);
    await askHost(host, (client) => client.ChangeBenchSettings({ projectTrust: false }));
    await expectOn(projectTrustSwitchIn(window), false);
  });

  it("opens at a Project with Project settings in the menu on its row, with its name and folder; its switch is switched off and on, for that Project alone, shows another Client's change, and is as it was after a reload", async () => {
    const host = await startHost();
    await startSessions(host, [app, site]);
    const { reload, window } = openWindow();
    const projectPage = settingsPageIn(window, "frame.projectSettings");
    const switchOfSite = projectTrustSwitchIn(window, "frame.projectSettings");

    await openProjectSettingsIn(window, "site");
    await expect.element(projectPage.getByRole("heading", { name: "site" })).toBeVisible();
    await expect.element(projectPage.getByText(site, { exact: true })).toBeVisible();
    await expect
      .element(switchOfSite)
      .toHaveAccessibleDescription(text("settings.projectTrust.ofProject"));
    await expectOn(switchOfSite, true);
    await switchOfSite.click();
    await expectOn(switchOfSite, false);
    await expect
      .poll(() => projectsTrustAtHost(host))
      .toEqual([
        [app, true],
        [site, false],
      ]);
    await reload();
    await openProjectSettingsIn(window, "site");
    await expect.element(projectPage.getByRole("heading", { name: "site" })).toBeVisible();
    await expectOn(switchOfSite, false);
    await openProjectSettingsIn(window, "app");
    await expect.element(projectPage.getByRole("heading", { name: "app" })).toBeVisible();
    await expectOn(projectTrustSwitchIn(window, "frame.projectSettings"), true);
    await openProjectSettingsIn(window, "site");
    await expect.element(projectPage.getByRole("heading", { name: "site" })).toBeVisible();
    await expectOn(switchOfSite, false);
    await switchOfSite.click();
    await expectOn(switchOfSite, true);
    await expect
      .poll(() => projectsTrustAtHost(host))
      .toEqual([
        [app, true],
        [site, true],
      ]);
    const siteId = await projectIdOf(host, site);
    await askHost(host, (client) =>
      client.ChangeProjectTrust({ projectId: siteId, projectTrust: false }),
    );
    await expectOn(switchOfSite, false);
  });

  it("shows a Project's switch off and locked, with its reason, while Project Trust is off for all Projects, and the Project's own setting once it is on again", async () => {
    const host = await startHost();
    await startSessions(host, [app, site]);
    const siteId = await projectIdOf(host, site);
    await askHost(host, (client) => client.ChangeBenchSettings({ projectTrust: false }));
    const { window } = openWindow();
    const shown = projectTrustSwitchIn(window, "frame.projectSettings");

    await openProjectSettingsIn(window, "app");
    await expectOn(shown, false);
    await expect.element(shown).toBeDisabled();
    await expect
      .element(shown)
      .toHaveAccessibleDescription(
        `${text("settings.projectTrust.ofProject")} ${text("settings.projectTrust.locked")}`,
      );
    await askHost(host, (client) => client.ChangeBenchSettings({ projectTrust: true }));
    await expectOn(shown, true);
    await expect.element(shown).toBeEnabled();
    await expect
      .element(shown)
      .toHaveAccessibleDescription(text("settings.projectTrust.ofProject"));

    await askHost(host, (client) =>
      client.ChangeProjectTrust({ projectId: siteId, projectTrust: false }),
    );
    await openProjectSettingsIn(window, "site");
    await expectOn(shown, false);
    await expect.element(shown).toBeEnabled();
    await askHost(host, (client) => client.ChangeBenchSettings({ projectTrust: false }));
    await expect.element(shown).toBeDisabled();
    await askHost(host, (client) => client.ChangeBenchSettings({ projectTrust: true }));
    await expect.element(shown).toBeEnabled();
    await expectOn(shown, false);
  });

  it("opens the menu on a Project's row by keyboard as well, and the row's New Session control still starts and opens a Session, also from the Settings page", async () => {
    const host = await startHost();
    await startSessions(host, [app]);
    const { address, window } = openWindow();
    await expect.element(openProjectIn(window)).toHaveTextContent("app");

    projectMenuIn(window, "app").element().focus();
    await userEvent.keyboard("{Enter}");
    await expect
      .element(window.getByRole("menuitem", { name: text("frame.projectSettings") }))
      .toBeVisible();
    await userEvent.keyboard("{ArrowDown}{Enter}");
    await expect.element(settingsPageIn(window, "frame.projectSettings")).toBeVisible();

    const before = sessionIdIn(address());
    await newSessionIn(window, "app").click();
    await expect.poll(() => sessionIdIn(address())).not.toBe(before);
    await expect.element(openProjectIn(window)).toHaveTextContent("app");
    await expect.poll(() => settingsPageIn(window, "frame.projectSettings").query()).toBeNull();
    await expect.poll(async () => (await sessionsOf(host))[0]?.sessions.length).toBe(2);
  });

  it("a change of a Project's switch that does not reach the Host leaves it as it was, and the frame says why", async () => {
    const host = await startHost();
    await startSessions(host, [app]);
    const { window } = openWindow();
    await openProjectSettingsIn(window, "app");
    const shown = projectTrustSwitchIn(window, "frame.projectSettings");
    await expectOn(shown, true);

    await commands.stopHost(host.url);
    await shown.click();

    await expect
      .element(window.getByRole("alert"))
      .toHaveTextContent(text("problem.hostUnreachable"));
    await expectOn(shown, true);
  });

  it("shows the idle time in force, 30 minutes at first, offers the eight choices in Orca's order, keeps a pick across a reload, and shows another Client's change", async () => {
    const host = await startHost();
    await startSessions(host, [app]);
    const { reload, window } = openWindow();
    const shown = idleTimeIn(window);

    await openSettingsIn(window);
    await expect.element(shown).toHaveTextContent(text("settings.idleTime.30"));
    await expect.element(shown).toHaveAccessibleDescription(text("settings.idleTime.about"));
    await shown.click();
    await expect
      .poll(() =>
        window
          .getByRole("listbox", { name: text("settings.idleTime") })
          .getByRole("option")
          .elements()
          .map((option) => option.textContent),
      )
      .toEqual(idleTimeTexts.map((key) => text(key)));
    await window.getByRole("option", { name: text("settings.idleTime.60") }).click();
    await expect.element(shown).toHaveTextContent(text("settings.idleTime.60"));
    await expect.poll(() => idleTimeAtHost(host)).toBe(60);

    await reload();
    await openSettingsIn(window);
    await expect.element(shown).toHaveTextContent(text("settings.idleTime.60"));
    await askHost(host, (client) => client.ChangeBenchSettings({ idleTime: null }));
    await expect.element(shown).toHaveTextContent(text("settings.idleTime.never"));
    await shown.click();
    await window.getByRole("option", { name: text("settings.idleTime.1440") }).click();
    await expect.poll(() => idleTimeAtHost(host)).toBe(1440);
  });

  it("shows what Enter does while a Turn runs, sending into it at first, keeps a pick across a reload, and shows another Client's change", async () => {
    const host = await startHost();
    await startSessions(host, [app]);
    const { reload, window } = openWindow();
    const shown = settingsPageIn(window).getByRole("combobox", { name: text("settings.enter") });
    const atHost = async () =>
      (await askHost(host, (client) => client.OpenBenchSettings().pipe(Stream.runHead))).pipe(
        Option.map(({ enterWhileTurnRuns }) => enterWhileTurnRuns),
        Option.getOrUndefined,
      );

    await openSettingsIn(window);
    await expect.element(shown).toHaveTextContent(text("settings.enter.send"));
    await expect.element(shown).toHaveAccessibleDescription(text("settings.enter.about"));
    await shown.click();
    await window.getByRole("option", { name: text("settings.enter.queue") }).click();
    await expect.element(shown).toHaveTextContent(text("settings.enter.queue"));
    await expect.poll(atHost).toBe("queue");

    await reload();
    await openSettingsIn(window);
    await expect.element(shown).toHaveTextContent(text("settings.enter.queue"));
    await askHost(host, (client) => client.ChangeBenchSettings({ enterWhileTurnRuns: "send" }));
    await expect.element(shown).toHaveTextContent(text("settings.enter.send"));
  });

  it("switches going on after a restart off and on, on at first, keeps it across a reload, and shows another Client's change; switched off, a cut Turn stays cut", async () => {
    const { host, playUntil, reload, sessionId, window } = await sessionInWindow({
      recording: continuedTurn,
    });
    const shown = settingsPageIn(window).getByRole("switch", {
      name: text("settings.continueCutTurns"),
    });
    await openSettingsIn(window);
    await expect.element(shown).toBeChecked();
    await expect
      .element(shown)
      .toHaveAccessibleDescription(text("settings.continueCutTurns.about"));
    await shown.click();
    await expect.element(shown).not.toBeChecked();
    await expect.poll(() => continueCutTurnsAtHost(host)).toBe(false);
    await reload();
    await openSettingsIn(window);
    await expect.element(shown).not.toBeChecked();
    await askHost(host, (client) => client.ChangeBenchSettings({ continueCutTurns: true }));
    await expect.element(shown).toBeChecked();
    await shown.click();
    await expect.poll(() => continueCutTurnsAtHost(host)).toBe(false);
    await closeSettingsIn(window);
    await sendIn(window, await commands.recordedMessage(continuedTurn));
    await playUntil(itsCommandRuns);

    await commands.stopHostMovingClock(host.url);
    const back = await startHost({
      dataFolder: host.dataFolder,
      port: host.port,
      access: host.access,
      recording: continuedTurn,
      clockAt: 60_000,
    });
    await expect
      .element(regionIn(window).getByText(text("session.turn.cut")), { timeout: 10_000 })
      .toBeVisible();
    await commands.advanceClock(back.url, 300_000);
    await askHost(back, (client) =>
      client.RenameSession({ sessionId: sessionId(), title: "After five minutes" }),
    );
    await expect.element(window.getByText("After five minutes").first()).toBeVisible();

    await expect.poll(async () => (await savedSession(back, sessionId()))?.turns.length).toBe(1);
    await expect
      .poll(() => regionIn(window).getByText(text("session.continued")).query())
      .toBeNull();
    await openSettingsIn(window);
    await shown.click();
    await expect.poll(() => continueCutTurnsAtHost(back)).toBe(true);
  });

  it("switches the login shell's environment off and on, on at first, after which the / menu asks the Harness again as it opens; keeps it across a reload and the Host's restart, and shows another Client's change", async () => {
    const { all, host, reload, told, window } = await sessionWithSlashCommands();
    const shown = settingsPageIn(window).getByRole("switch", {
      name: text("settings.loginShellEnvironment"),
    });
    const before = told.declared.slashCommands
      .filter(({ name }) => name !== "clear")
      .map(({ name }) => `/${name}`);
    const closesTheMenu = async () => {
      await messageBoxIn(window).fill("");
      await expect.element(slashMenuIn(window)).not.toBeInTheDocument();
    };
    await commands.addUsersOwnCommand(host.url, "just-added");
    await messageBoxIn(window).fill("/");
    await expect.poll(() => menuRowsIn(all).names).toEqual(before);
    await commands.advanceClock(host.url, 1000);
    expect(menuRowsIn(all).names).toEqual(before);
    await closesTheMenu();

    await openSettingsIn(window);
    await expect.element(shown).toBeChecked();
    await expect
      .element(shown)
      .toHaveAccessibleDescription(text("settings.loginShellEnvironment.about"));
    await shown.click();
    await expect.element(shown).not.toBeChecked();
    await expect.poll(() => loginShellEnvironmentAtHost(host)).toBe(false);
    await closeSettingsIn(window);
    await messageBoxIn(window).fill("/");
    await expect
      .poll(async () => {
        await commands.advanceClock(host.url, 100);
        return menuRowsIn(all).names;
      })
      .toEqual([...before, "/just-added"]);
    await closesTheMenu();

    await reload();
    await openSettingsIn(window);
    await expect.element(shown).not.toBeChecked();
    await askHost(host, (client) => client.ChangeBenchSettings({ loginShellEnvironment: true }));
    await expect.element(shown).toBeChecked();
    await shown.click();
    await expect.element(shown).not.toBeChecked();
    await expect.poll(() => loginShellEnvironmentAtHost(host)).toBe(false);
    await commands.stopHost(host.url);
    const back = await startHost({
      dataFolder: host.dataFolder,
      port: host.port,
      access: host.access,
    });
    await reload();
    await openSettingsIn(window);
    await expect.element(shown).not.toBeChecked();
    await shown.click();
    await expect.element(shown).toBeChecked();
    await expect.poll(() => loginShellEnvironmentAtHost(back)).toBe(true);
  });

  it("a pick of the idle time that does not reach the Host leaves it as it was, and the frame says why", async () => {
    const host = await startHost();
    await startSessions(host, [app]);
    const { window } = openWindow();
    await openSettingsIn(window);
    const shown = idleTimeIn(window);
    await expect.element(shown).toHaveTextContent(text("settings.idleTime.30"));

    await commands.stopHost(host.url);
    await shown.click();
    await window.getByRole("option", { name: text("settings.idleTime.15") }).click();

    await expect
      .element(window.getByRole("alert"))
      .toHaveTextContent(text("problem.hostUnreachable"));
    await expect.element(shown).toHaveTextContent(text("settings.idleTime.30"));
  });

  it("a fault in the Settings page shows the soft message of the main area's fault boundary, whose Close leaves the page, while the sidebar still lists and opens Sessions", async () => {
    shell.throwing = ["settingsPage"];
    const host = await startHost();
    await startSessions(host, [app, site]);
    const { window } = openWindow();
    await expect.element(openProjectIn(window)).toHaveTextContent("site");
    const page = settingsPageIn(window);

    await openSettingsIn(window);
    await expect.element(page.getByText(text("fault.settingsPage"))).toBeVisible();
    await expect.element(page.getByRole("button", { name: text("fault.retry") })).toBeVisible();
    await page.getByRole("button", { name: text("fault.close") }).click();
    await expect.element(openProjectIn(window)).toHaveTextContent("site");
    await openSettingsIn(window);
    await expect.element(page.getByText(text("fault.settingsPage"))).toBeVisible();
    await rowOfProject(window, "app").click();

    await expect.element(openProjectIn(window)).toHaveTextContent("app");
    await expect.element(messageBoxIn(window)).toBeVisible();
  });

  it("keeps the open Session where the user had scrolled to while the Settings page covers it", async () => {
    const { list, playUntil, window } = await sessionInWindow({ recording: stoppedTurn }, 300);
    const [task = ""] = await commands.recordedMessages(stoppedTurn);
    await sendIn(window, task);
    await playUntil(answerArriving);
    await stopButtonIn(window).click();
    await playUntil(turnEnded);
    await expect.poll(() => scrollRangeOf(list())).toBeGreaterThan(300);
    scrollListTo(list(), 40);
    await expect.poll(() => list()?.scrollTop).toBe(40);
    await expect
      .element(window.getByRole("button", { name: text("session.latest") }))
      .toBeVisible();

    await openSettingsIn(window);
    await closeSettingsIn(window);

    await expect.poll(() => list()?.scrollTop).toBe(40);
    await expect
      .element(window.getByRole("button", { name: text("session.latest") }))
      .toBeVisible();
  });
});
