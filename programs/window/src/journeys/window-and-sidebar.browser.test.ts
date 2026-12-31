import { ClientRequestId, SessionId } from "@dm-bench/core/shapes";
import type { PermissionMode, SessionItem } from "@dm-bench/core/shapes";
import { text } from "@dm-bench/core/texts";
import { Effect } from "effect";
import { describe, expect, it } from "vite-plus/test";
import { commands, userEvent } from "vite-plus/test/browser";
import type { FrameLocator, Locator } from "vite-plus/test/browser";

import {
  askHost,
  harnessOf,
  hostHolds,
  hostIdOf,
  listOf,
  savedSession,
  sessionsOf,
  startSessions,
  titleAtHost,
} from "../../test-support/asking-the-host.ts";
import type { SavedSession } from "../../test-support/asking-the-host.ts";
import type { RunningHost } from "../../test-support/hosts.ts";
import { permissionAllowed } from "../../test-support/recordings.ts";
import {
  answerArriving,
  answerOf,
  requestWaiting,
  requestsIn,
  toolCallIn,
  turnEnded,
} from "../../test-support/saved-sessions.ts";
import {
  renamedByHost,
  playUntilIn,
  sessionInWindow,
  setAsRecorded,
  turnChangingFiles,
  twoSessionsInWindow,
} from "../../test-support/sessions-in-window.ts";
import { shell } from "../../test-support/shell-state.ts";
import type { RequestSent } from "../../test-support/shell-state.ts";
import {
  expectIdsOfTheirOwn,
  setInFront,
  startHost,
  uuid,
} from "../../test-support/stand-in-shell.ts";
import {
  addressOf,
  answerIn,
  app,
  buttonIn,
  changesCardIn,
  confirmDelete,
  cutShort,
  deleteInMenu,
  headIn,
  markOfProject,
  marksOf,
  messageBoxIn,
  modePicked,
  newSessionIn,
  openProjectIn,
  openWindow,
  panelIn,
  panelPartsOf,
  permissionModeIn,
  pickFolderIn,
  pickIn,
  regionIn,
  renameInMenu,
  requestCardIn,
  rowIn,
  rowOfProject,
  sendIn,
  sessionIdIn,
  shownText,
  sidebarIn,
  sidebarOf,
  site,
  stopButtonIn,
  switchTo,
  titleFieldIn,
  visibleText,
} from "../../test-support/window-page.ts";

const settingsChangesSent = () =>
  shell.requestIds.filter(({ name }) => name === "ChangeSessionSettings");

const askedWithoutItsId = (request: RequestSent | undefined) =>
  request?.asked.replace(request.id, "");

const namesOfRequestsSent = () => shell.requestIds.map(({ name }) => name);

describe("the Window", () => {
  it("shows the empty state with one offer, picking a folder, when the Host has no Project", async () => {
    await startHost();

    const { window } = openWindow();

    await expect
      .element(window.getByRole("button", { name: text("frame.pickFolder") }))
      .toBeVisible();
    await expect.element(window.getByRole("button")).toHaveLength(1);
  });

  it("makes the picked folder a Project and opens a new Session in it, with the session view in the main area", async () => {
    const host = await startHost();
    const { address, window } = openWindow();

    shell.picks = [app];
    await pickFolderIn(window);

    await expect.element(openProjectIn(window)).toHaveTextContent("app");
    await expect.element(messageBoxIn(window)).toBeVisible();
    await expect
      .element(window.getByRole("region", { name: text("session.items") }))
      .toHaveTextContent("");
    const [project] = await sessionsOf(host);
    expect(project?.folder).toBe(app);
    expect(project?.sessions).toHaveLength(1);
    expect(address()).toBe(addressOf(await hostIdOf(host), project?.sessions[0] ?? ""));
  });

  it("opens the same Project and a new Session in it when the same folder is picked again", async () => {
    const host = await startHost();
    const { address, window } = openWindow();
    shell.picks = [app];
    await pickFolderIn(window);
    await expect.element(openProjectIn(window)).toHaveTextContent("app");
    const first = address();

    shell.picks = [app];
    await pickFolderIn(window);

    await expect.poll(address).not.toBe(first);
    const projects = await sessionsOf(host);
    expect(projects).toHaveLength(1);
    expect(projects[0]?.sessions).toHaveLength(2);
    expect(address()).toBe(addressOf(await hostIdOf(host), projects[0]?.sessions[1] ?? ""));
  });

  it("leaves the Window as it is when the picker closes without a folder", async () => {
    const host = await startHost();
    const { window } = openWindow();

    shell.picks = [];
    await pickFolderIn(window);

    await expect
      .element(window.getByRole("button", { name: text("frame.pickFolder") }))
      .toBeEnabled();
    expect(await sessionsOf(host)).toEqual([]);
  });

  it("says why when the Host refuses the picked folder, and stays as it was", async () => {
    const host = await startHost();
    const { window } = openWindow();

    shell.picks = ["code/app"];
    await pickFolderIn(window);

    await expect.element(window.getByRole("alert")).toHaveTextContent(
      text("problem.hostRefused", {
        detail: "A Project's folder is named by its absolute path.",
      }),
    );
    await expect
      .element(window.getByRole("button", { name: text("frame.pickFolder") }))
      .toBeEnabled();
    expect(await sessionsOf(host)).toEqual([]);
  });

  it("says why when the Shell's folder picker fails, and stays as it was", async () => {
    const host = await startHost();
    const { window } = openWindow();

    shell.pickerBreaks = true;
    await pickFolderIn(window);

    await expect
      .element(window.getByRole("alert"))
      .toHaveTextContent(text("problem.shellFailed", { detail: "Error: The picker broke." }));
    expect(await sessionsOf(host)).toEqual([]);
  });

  it("starts another Session in the open Project with the Project's control for a new Session, and opens it", async () => {
    const host = await startHost();
    const { address, window } = openWindow();
    shell.picks = [app];
    await pickFolderIn(window);
    await expect.element(openProjectIn(window)).toHaveTextContent("app");
    const first = address();

    await newSessionIn(window, "app").click();

    await expect.poll(address).not.toBe(first);
    const projects = await sessionsOf(host);
    expect(projects.map((project) => project.folder)).toEqual([app]);
    expect(projects[0]?.sessions).toHaveLength(2);
    expect(address()).toBe(addressOf(await hostIdOf(host), projects[0]?.sessions[1] ?? ""));
    await expect.element(openProjectIn(window)).toHaveTextContent("app");
  });

  it("sends each Client Request under an id of its own", async () => {
    await startHost();
    const { window } = openWindow();
    shell.picks = [app];
    await pickFolderIn(window);
    await expect.element(openProjectIn(window)).toHaveTextContent("app");

    await messageBoxIn(window).fill(await commands.recordedMessage());
    await userEvent.keyboard("{Enter}");

    await expect
      .poll(namesOfRequestsSent)
      .toEqual(expect.arrayContaining(["ProjectForFolder", "StartSession", "SendMessage"]));
    expectIdsOfTheirOwn(shell.requestIds);
  });

  it("sends the same action, done twice, under two ids", async () => {
    const { window } = await sessionInWindow();
    const before = settingsChangesSent().length;
    const pick = async (mode: PermissionMode) => {
      const asked = settingsChangesSent().length;
      await pickIn(window, permissionModeIn(window), text(`session.permissionMode.${mode}`));
      await expect.element(permissionModeIn(window)).toHaveAccessibleName(modePicked(mode));
      await expect.poll(() => settingsChangesSent().length).toBe(asked + 1);
    };

    await pick("acceptEdits");
    await pick("askForApproval");
    await pick("acceptEdits");

    const [first, , second] = settingsChangesSent().slice(before);
    expect(first?.id).toMatch(uuid);
    expect(askedWithoutItsId(first)).toContain("acceptEdits");
    expect(askedWithoutItsId(second)).toBe(askedWithoutItsId(first));
    expect(second?.id).not.toBe(first?.id);
  });

  it("says that the Host refused a message, and a change, whose id was used before, and shows no id", async () => {
    const { host, sessionId, view, window } = await sessionInWindow();
    const requestId = ClientRequestId.make(crypto.randomUUID());
    await askHost(host, (client) =>
      client.RenameSession({ requestId, sessionId: sessionId(), title: "Tea notes" }),
    );
    const makesIds = view()?.crypto ?? expect.fail("The page has not loaded.");
    Reflect.defineProperty(makesIds, "randomUUID", { value: () => requestId, configurable: true });

    await sendIn(window, "Hello");

    const alert = window.getByRole("alert");
    await expect.element(alert).toHaveTextContent(text("session.refused.itemIdTaken"));
    await expect.element(alert).not.toHaveTextContent(requestId);
    await expect.element(messageBoxIn(window)).toHaveValue("Hello");

    await pickIn(window, permissionModeIn(window), text("session.permissionMode.acceptEdits"));

    await expect.element(alert).toHaveTextContent(text("problem.requestIdUsed"));
    await expect.element(alert).not.toHaveTextContent(requestId);
    expect(await savedSession(host, sessionId())).toMatchObject({ items: [], turns: [] });
    Reflect.deleteProperty(makesIds, "randomUUID");
    // This page was made to use one id for all it asked, which the check after a journey refuses.
    shell.requestIds.length = 0;
  });

  it("files a Session under its Host: an address naming it under another Host opens this Host's latest", async () => {
    const other = await startHost();
    const otherId = await hostIdOf(other);
    const host = await startHost();
    const [older, latest] = await startSessions(host, [app, site]);

    const { address, window } = openWindow(addressOf(otherId, older?.id ?? ""));

    await expect.element(openProjectIn(window)).toHaveTextContent("site");
    expect(address()).toBe(addressOf(await hostIdOf(host), latest?.id ?? ""));
  });

  it("says that the Host cannot be reached, and why, when the Host refuses the Window's access", async () => {
    const host = await startHost();
    shell.host = { ...host, access: "not-the-windows-access" };

    const { window } = openWindow();

    await expect
      .element(window.getByRole("status"))
      .toMatchTextContent(text("problem.hostUnreachable", { detail: "" }));
  });
});

// The recording of a first message with the answer of its title call, and the title the
// Harness made in it.
const titleCall = "title-call";

const madeTitle = "Cat Who Learned to Bake Bread";

describe("the sidebar", () => {
  it("shows the Projects by their folders' names with the full path on hover, each with its Sessions, the newest activity first, and the order holds still while an answer streams", async () => {
    const host = await startHost();
    const [inApp, inSite, newer] = await startSessions(host, [app, site, app]);
    const { all, shownAnswer, window } = openWindow(
      addressOf(await hostIdOf(host), inApp?.id ?? ""),
    );
    await setAsRecorded(host, inApp?.id ?? SessionId.make(""), window);

    await expect
      .poll(() => sidebarOf(all))
      .toEqual([
        { name: "app", path: app, sessions: [newer?.id, inApp?.id] },
        { name: "site", path: site, sessions: [inSite?.id] },
      ]);
    await sendIn(window, await commands.recordedMessage());

    // The message is the newest activity of its Project.
    await expect.poll(() => sidebarOf(all)[0]?.sessions).toEqual([inApp?.id, newer?.id]);
    const orders: Array<ReadonlyArray<string | undefined>> = [];
    await playUntilIn(host, () => inApp?.id ?? SessionId.make(""))(turnEnded, async (saved) => {
      if (answerArriving(saved)) {
        await expect.poll(shownAnswer).not.toBeNull();
        orders.push(sidebarOf(all).flatMap((project) => project.sessions));
      }
    });
    expect(orders.length).toBeGreaterThanOrEqual(2);
    expect(new Set(orders.map((order) => order.join()))).toEqual(
      new Set([[inApp?.id, newer?.id, inSite?.id].join()]),
    );
  });

  it("opens a Session with a click, with its whole Session Record, marks it as the open one, and shows it again after a reload", async () => {
    const { address, all, items, playUntil, reload, sessionId, window } = await sessionInWindow();
    const message = await commands.recordedMessage();
    await sendIn(window, message);
    await playUntil(turnEnded);
    await expect.element(answerIn(window)).toBeVisible();
    const answered = sessionId();
    const before = items();
    await newSessionIn(window, "app").click();
    await expect.poll(() => sessionIdIn(address())).not.toBe(answered);
    const other = sessionIdIn(address());
    await expect.poll(items).toEqual([]);

    await sidebarIn(window)
      .getByRole("link", { name: cutShort(message) })
      .click();

    await expect.element(answerIn(window)).toBeVisible();
    await expect.poll(items).toEqual(before);
    expect(sessionIdIn(address())).toBe(answered);
    expect(rowIn(all, answered)?.open).toBe(true);
    expect(rowIn(all, other)?.open).toBe(false);
    await reload();
    await expect.element(answerIn(window)).toBeVisible();
    await expect.poll(() => rowIn(all, answered)?.open).toBe(true);
    expect(sessionIdIn(address())).toBe(answered);
    expect(items()).toEqual(before);
  });

  it("starts a new Session with its Project's control, opens it and shows it at once as New Session; after its first message the row and the head show the message cut short", async () => {
    const { address, all, host, window } = await sessionInWindow();
    const first = sessionIdIn(address());

    await newSessionIn(window, "app").click();

    await expect.poll(() => sessionIdIn(address())).not.toBe(first);
    const started = sessionIdIn(address());
    expect(rowIn(all, started)).toEqual({ title: text("frame.untitled"), open: true });
    await expect.element(headIn(window)).toHaveTextContent(text("frame.untitled"));
    expect(sidebarOf(all)[0]?.sessions).toEqual([started, first]);
    await setAsRecorded(host, started, window);
    const message = await commands.recordedMessage();
    await sendIn(window, message);

    await expect.poll(() => rowIn(all, started)?.title).toBe(cutShort(message));
    await expect.element(headIn(window)).toHaveTextContent(cutShort(message));
    const [project] = await listOf(host);
    expect(project?.sessions.find((row) => row.id === started)?.title).toBe(cutShort(message));
    expect(rowIn(all, first)?.title).toBe(text("frame.untitled"));
    // The recording holds no title call's answer: the call fails, and nothing says so.
    await commands.advanceClock(host.url, 60_000);
    await expect.element(headIn(window)).toHaveTextContent(cutShort(message));
    expect(rowIn(all, started)?.title).toBe(cutShort(message));
    await expect.element(window.getByRole("alert")).not.toBeInTheDocument();
  });

  it("shows a new Session as New Session, then its first message cut short, then the title the Harness made, in the sidebar and above the conversation, without a reload", async () => {
    const { all, host, playUntil, sessionId, window } = await sessionInWindow({
      recording: titleCall,
    });
    const started = sessionId();
    expect(rowIn(all, started)?.title).toBe(text("frame.untitled"));
    await expect.element(headIn(window)).toHaveTextContent(text("frame.untitled"));
    const message = await commands.recordedMessage(titleCall);

    await sendIn(window, message);
    await expect.poll(() => rowIn(all, started)?.title).toBe(cutShort(message));
    await expect.element(headIn(window)).toHaveTextContent(cutShort(message));
    await commands.advanceClock(host.url, 2500);

    await expect.poll(() => rowIn(all, started)?.title).toBe(madeTitle);
    await expect.element(headIn(window)).toHaveTextContent(madeTitle);
    await playUntil(turnEnded);
    await expect.element(headIn(window)).toHaveTextContent(madeTitle);
    expect(rowIn(all, started)?.title).toBe(madeTitle);
  });

  it("adds a picked folder's Project and its new Session without a reload, and gives a folder that is already a Project a new Session and no second Project", async () => {
    await startHost();
    const { address, all, window } = openWindow();
    shell.picks = [app];
    await pickFolderIn(window);
    await expect.poll(() => sidebarOf(all).length).toBe(1);

    shell.picks = [site];
    await sidebarIn(window)
      .getByRole("button", { name: text("frame.pickFolder") })
      .click();

    await expect
      .poll(() => sidebarOf(all).map(({ name, sessions }) => [name, sessions.length]))
      .toEqual([
        ["app", 1],
        ["site", 1],
      ]);
    await expect.poll(() => sessionIdIn(address())).toBe(sidebarOf(all)[1]?.sessions[0]);
    await expect.poll(() => rowIn(all, sessionIdIn(address()))?.open).toBe(true);
    await expect.element(openProjectIn(window)).toHaveTextContent("site");
    shell.picks = [app];
    await pickFolderIn(window);
    await expect
      .poll(() => sidebarOf(all).map(({ name, sessions }) => [name, sessions.length]))
      .toEqual([
        ["app", 2],
        ["site", 1],
      ]);
    await expect.poll(() => sessionIdIn(address())).toBe(sidebarOf(all)[0]?.sessions[0]);
    await expect.poll(() => rowIn(all, sessionIdIn(address()))?.open).toBe(true);
    await expect.element(openProjectIn(window)).toHaveTextContent("app");
  });

  it("says in the main area that a Session can be picked or started when a Project has none open, shows a Session another Client starts without a reload, and the list as the Host holds it once a lost connection is back", async () => {
    const host = await startHost();
    const project = await askHost(host, (client) => client.ProjectForFolder({ folder: app }));
    const { all, window } = openWindow();

    await expect.element(window.getByText(text("frame.noSessionOpen"))).toBeVisible();
    expect(sidebarOf(all)).toEqual([{ name: "app", path: app, sessions: [] }]);
    const started = await askHost(host, (client) => client.StartSession({ projectId: project.id }));
    await expect.poll(() => sidebarOf(all)[0]?.sessions).toEqual([started.id]);
    expect(rowIn(all, started.id)).toEqual({ title: text("frame.untitled"), open: false });
    await expect.element(window.getByText(text("frame.noSessionOpen"))).toBeVisible();

    await commands.stopHost(host.url);
    const back = await startHost({
      dataFolder: host.dataFolder,
      port: host.port,
      access: host.access,
    });
    const meanwhile = await askHost(back, (client) =>
      client.StartSession({ projectId: project.id }),
    );

    await expect
      .poll(() => sidebarOf(all)[0]?.sessions, { timeout: 10_000 })
      .toEqual([meanwhile.id, started.id]);
  });

  it("shows the empty state of a first start, with no sidebar, when the Host has no Project", async () => {
    await startHost();

    const { window } = openWindow();

    await expect.element(window.getByText(text("frame.emptyState.title"))).toBeVisible();
    await expect.element(sidebarIn(window)).not.toBeInTheDocument();
  });
});

const textOfAnswer = (items: ReadonlyArray<SessionItem>) => {
  const answer = answerOf(items);
  return answer?.content._tag === "AnswerText" ? answer.content.text : "";
};

const itemIdsOf = (saved: SavedSession | undefined) => saved?.items.map((item) => item.id);

// Each a second after the one before, so that the last has the newest activity.
const startSessionsInTurn = async (host: RunningHost, folders: ReadonlyArray<string>) => {
  const started = [];
  for (const folder of folders) {
    await commands.advanceClock(host.url, 1000);
    started.push(...(await startSessions(host, [folder])));
  }
  return started;
};

describe("the Window at start", () => {
  it("opens the Session with the newest activity when neither its address nor its browser storage names one", async () => {
    const host = await startHost();
    const sessions = await startSessionsInTurn(host, [app, site, app]);

    const { address, window } = openWindow();

    await expect.element(openProjectIn(window)).toHaveTextContent("app");
    expect(address()).toBe(addressOf(await hostIdOf(host), sessions[2]?.id ?? ""));
  });

  it("opens at a fresh start the Session that was open before, also when another has newer activity; opening another keeps it at once, and the next start opens that one", async () => {
    const host = await startHost();
    const [inApp, inSite] = await startSessionsInTurn(host, [app, site]);
    const hostId = await hostIdOf(host);
    const first = openWindow();
    await expect.element(openProjectIn(first.window)).toHaveTextContent("site");
    await switchTo(first.window, "app");

    await commands.stopHost(host.url);
    await startHost({ dataFolder: host.dataFolder });
    const restarted = openWindow();

    await expect.element(openProjectIn(restarted.window)).toHaveTextContent("app");
    expect(restarted.address()).toBe(addressOf(hostId, inApp?.id ?? ""));
    await switchTo(restarted.window, "site");
    const again = openWindow();
    await expect.element(openProjectIn(again.window)).toHaveTextContent("site");
    expect(again.address()).toBe(addressOf(hostId, inSite?.id ?? ""));
  });

  it("opens the Session its address names, as after a reload, whatever its browser storage names and though another changed later", async () => {
    const host = await startHost();
    const [older] = await startSessionsInTurn(host, [app, site]);
    const named = addressOf(await hostIdOf(host), older?.id ?? "");
    const first = openWindow();
    await expect.element(openProjectIn(first.window)).toHaveTextContent("site");

    const { address, reload, window } = openWindow(named);
    await expect.element(openProjectIn(window)).toHaveTextContent("app");
    // A second window of the same Host opens the other Session, which its storage keeps then.
    const beside = openWindow("", 600, { beside: true });
    await expect.element(openProjectIn(beside.window)).toHaveTextContent("app");
    await switchTo(beside.window, "site");
    await reload();

    await expect.element(openProjectIn(window)).toHaveTextContent("app");
    expect(address()).toBe(named);
  });

  it("passes over a Session its address or its browser storage names that the list does not hold, and opens the next in their order; with no Session at all, none is open", async () => {
    const host = await startHost();
    const [older] = await startSessionsInTurn(host, [app, site]);
    const hostId = await hostIdOf(host);
    const first = openWindow();
    await expect.element(openProjectIn(first.window)).toHaveTextContent("site");
    await switchTo(first.window, "app");
    const unknown = openWindow(addressOf(hostId, "a-session-of-no-list"));
    await expect.element(openProjectIn(unknown.window)).toHaveTextContent("app");
    expect(unknown.address()).toBe(addressOf(hostId, older?.id ?? ""));
    await commands.stopHost(host.url);
    // A Host of the same id whose Data Folder holds other Sessions.
    const other = await startHost();
    const [, latest] = await startSessionsInTurn(other, [app, site]);
    await commands.stopHost(other.url);
    const same = await startHost({
      dataFolder: (await commands.copyDataFolder(other.dataFolder, hostId)).dataFolder,
    });

    const { address, window } = openWindow();

    await expect.element(openProjectIn(window)).toHaveTextContent("site");
    expect(address()).toBe(addressOf(hostId, latest?.id ?? ""));
    await commands.stopHost(same.url);
    // A Host of the same id with a Project and no Session.
    const empty = await startHost();
    await askHost(empty, (client) => client.ProjectForFolder({ folder: app }));
    await commands.stopHost(empty.url);
    await startHost({
      dataFolder: (await commands.copyDataFolder(empty.dataFolder, hostId)).dataFolder,
    });
    const none = openWindow();
    await expect.element(none.window.getByText(text("frame.noSessionOpen"))).toBeVisible();
    expect(none.address()).toBe("");
  });

  it("keeps the open Session filed under its Host: a Host with another id that holds the same Sessions does not use that entry, and does not lose it", async () => {
    const host = await startHost();
    const [older, newer] = await startSessionsInTurn(host, [app, site]);
    const hostId = await hostIdOf(host);
    const first = openWindow();
    await expect.element(openProjectIn(first.window)).toHaveTextContent("site");
    await switchTo(first.window, "app");
    await commands.stopHost(host.url);
    const copy = await commands.copyDataFolder(host.dataFolder);
    const other = await startHost({ dataFolder: copy.dataFolder });

    const onOther = openWindow();

    await expect.element(openProjectIn(onOther.window)).toHaveTextContent("site");
    expect(onOther.address()).toBe(addressOf(copy.hostId, newer?.id ?? ""));
    await commands.stopHost(other.url);
    await startHost({ dataFolder: host.dataFolder });
    const back = openWindow();
    await expect.element(openProjectIn(back.window)).toHaveTextContent("app");
    expect(back.address()).toBe(addressOf(hostId, older?.id ?? ""));
  });

  it("opens the Session with the newest activity, and another with a click, when its browser storage can be neither read nor written", async () => {
    const host = await startHost();
    const [older] = await startSessionsInTurn(host, [app, site]);
    shell.storageBreaks = true;
    const first = openWindow();
    await expect.element(openProjectIn(first.window)).toHaveTextContent("site");

    await switchTo(first.window, "app");

    expect(first.address()).toBe(addressOf(await hostIdOf(host), older?.id ?? ""));
    // The page shares the browser storage of the journeys' page, where nothing was kept.
    expect(localStorage.length).toBe(0);
    const again = openWindow();
    await expect.element(openProjectIn(again.window)).toHaveTextContent("site");
  });
});

describe("several Sessions at once", () => {
  it("streams an answer in the open Session while the other's row shows Working; after switching back and forth each shows its whole Session Record, with no item twice and none missing, and a Turn that still runs goes on streaming", async () => {
    const { all, host, inApp, inSite, items, shownAnswer, window } = await twoSessionsInWindow();
    const message = await commands.recordedMessage();
    await sendIn(window, message);
    await switchTo(window, "app");
    await sendIn(window, message);

    await playUntilIn(host, () => inApp)(answerArriving);
    await expect.poll(shownAnswer).not.toBeNull();
    await expect.element(markOfProject(window, "site", "frame.mark.working")).toBeVisible();
    expect(marksOf(all)).toEqual({
      [inApp]: ["working", text("frame.mark.working"), text("frame.mark.working")],
      [inSite]: ["working", text("frame.mark.working"), text("frame.mark.working")],
    });

    await switchTo(window, "site");
    const siteMidway = await savedSession(host, inSite);
    await expect.poll(() => items().map((item) => item.id)).toEqual(itemIdsOf(siteMidway));
    expect(answerOf(siteMidway?.items ?? [])?.closing).toBeNull();
    const shownMidway = shownAnswer();
    expect(shownMidway).not.toBeNull();
    await commands.advanceClock(host.url, 800);
    await expect.poll(shownAnswer).not.toBe(shownMidway);

    await switchTo(window, "app");
    await expect
      .poll(() => items().map((item) => item.id))
      .toEqual(itemIdsOf(await savedSession(host, inApp)));
    const finished = await playUntilIn(host, () => inApp)(turnEnded);
    await expect
      .poll(() => shownText(shownAnswer()))
      .toBe(visibleText(textOfAnswer(finished.items)));
    expect(items().map((item) => item.id)).toEqual(itemIdsOf(finished));
    expect(new Set(items().map((item) => item.id)).size).toBe(items().length);

    await playUntilIn(host, () => inSite)(turnEnded);
    await switchTo(window, "site");
    const siteFinished = await savedSession(host, inSite);
    await expect.poll(() => items().map((item) => item.id)).toEqual(itemIdsOf(siteFinished));
    expect(shownText(shownAnswer())).toBe(visibleText(textOfAnswer(siteFinished?.items ?? [])));
    await expect.poll(() => marksOf(all)).toEqual({});
  });

  it("Stop ends the Turn of the open Session only, and the other row still shows Working", async () => {
    const { all, host, inApp, inSite, window } = await twoSessionsInWindow();
    const message = await commands.recordedMessage();
    await switchTo(window, "app");
    await sendIn(window, message);
    // The other Session's Turn starts later and so ends later.
    await commands.advanceClock(host.url, 3000);
    await switchTo(window, "site");
    await sendIn(window, message);
    await switchTo(window, "app");

    await stopButtonIn(window).click();
    const stopped = await playUntilIn(host, () => inApp)(turnEnded);

    expect(stopped.turns[0]?.end?.reason).toBe("interrupted");
    await expect.element(regionIn(window).getByText(text("session.turn.stopped"))).toBeVisible();
    expect((await savedSession(host, inSite))?.turns[0]?.end).toBeNull();
    await expect.poll(() => Object.keys(marksOf(all))).toEqual([inSite]);
    await expect.element(markOfProject(window, "site", "frame.mark.working")).toBeVisible();
    const finished = await playUntilIn(host, () => inSite)(turnEnded);
    expect(finished.turns[0]?.end?.reason).toBe("completed");
    // The other Session's Turn ended while it was not open.
    await expect
      .poll(() => marksOf(all))
      .toEqual({
        [inSite]: [
          "finishedUnread",
          text("frame.mark.finishedUnread"),
          text("frame.mark.finishedUnread"),
        ],
      });
  });

  it("shows Waiting for you, and not Working, on the row of a Session that is not open when its Harness Request opens; opening it shows the request card, and the answer reaches the waiting Turn", async () => {
    const { all, host, inApp, inSite, window } = await twoSessionsInWindow({
      recording: permissionAllowed,
    });
    await sendIn(window, await commands.recordedMessage(permissionAllowed));
    await switchTo(window, "app");

    const waiting = await playUntilIn(host, () => inSite)(requestWaiting);

    await expect.element(markOfProject(window, "site", "frame.mark.waitingForUser")).toBeVisible();
    expect(marksOf(all)).toEqual({
      [inSite]: [
        "waitingForUser",
        text("frame.mark.waitingForUser"),
        text("frame.mark.waitingForUser"),
      ],
    });
    await expect
      .element(markOfProject(window, "site", "frame.mark.working"))
      .not.toBeInTheDocument();
    await expect.element(requestCardIn(window)).not.toBeInTheDocument();
    await switchTo(window, "site");
    await expect
      .element(requestCardIn(window))
      .toHaveAttribute("data-request", requestsIn(waiting)[0]?.id ?? "");
    await buttonIn(window, "session.request.allow").click();
    const finished = await playUntilIn(host, () => inSite)(turnEnded);

    expect(finished.turns[0]?.end?.reason).toBe("completed");
    expect(toolCallIn(finished.items, "Write")?.closing).toBe("completed");
    expect(inApp).not.toBe(inSite);
    await expect.poll(() => marksOf(all)).toEqual({});
  });

  it("keeps what was typed and not sent in each of two Sessions across switching away and back, also when a request card took the message box's place meanwhile", async () => {
    const { host, inApp, window } = await twoSessionsInWindow({ recording: permissionAllowed });
    await messageBoxIn(window).fill("What I keep for site");
    await switchTo(window, "app");
    await sendIn(window, await commands.recordedMessage(permissionAllowed));
    await messageBoxIn(window).fill("What I keep for app");

    await switchTo(window, "site");
    await expect.element(messageBoxIn(window)).toHaveValue("What I keep for site");
    await playUntilIn(host, () => inApp)(requestWaiting);
    await switchTo(window, "app");
    await expect.element(requestCardIn(window)).toBeVisible();
    await expect.element(messageBoxIn(window)).not.toBeInTheDocument();
    await switchTo(window, "site");
    await switchTo(window, "app");
    await buttonIn(window, "session.request.allow").click();

    await expect.element(messageBoxIn(window)).toHaveValue("What I keep for app");
    await switchTo(window, "site");
    await expect.element(messageBoxIn(window)).toHaveValue("What I keep for site");
    await playUntilIn(host, () => inApp)(turnEnded);
    await switchTo(window, "app");
    await expect.element(messageBoxIn(window)).toHaveValue("What I keep for app");
  });
});

const rowNamed = (window: FrameLocator, title: string) =>
  sidebarIn(window).getByRole("link", { name: title, exact: true });

describe("renaming a Session", () => {
  it("Rename in the row's menu puts the title into an edit field in the row; Enter saves the name, and the sidebar and the head show it once the Host reports it", async () => {
    const { all, host, sessionId, window } = await sessionInWindow();
    await renamedByHost(host, all, sessionId(), "Tea notes");

    await renameInMenu(window, "Tea notes");

    const field = titleFieldIn(window, "Tea notes");
    await expect.element(field).toHaveFocus();
    await expect.element(field).toHaveValue("Tea notes");
    await userEvent.keyboard("Lighthouse   lens{Enter}");
    await expect.poll(() => rowIn(all, sessionId())?.title).toBe("Lighthouse lens");
    await expect.element(headIn(window)).toHaveTextContent("Lighthouse lens");
    await expect.element(field).not.toBeInTheDocument();
    await expect.element(rowNamed(window, "Lighthouse lens")).toHaveFocus();
    expect(await titleAtHost(host, sessionId())).toBe("Lighthouse lens");
    await expect.element(window.getByRole("alert")).not.toBeInTheDocument();
  });

  it("a double click on the row puts the title into an edit field; Escape and leaving the field drop the edit and keep the old title", async () => {
    const { all, host, sessionId, window } = await sessionInWindow();
    await renamedByHost(host, all, sessionId(), "Tea notes");

    await rowNamed(window, "Tea notes").dblClick();
    await expect.element(titleFieldIn(window, "Tea notes")).toHaveFocus();
    await userEvent.keyboard("Dropped by Escape{Escape}");
    await expect.element(rowNamed(window, "Tea notes")).toHaveFocus();
    await expect.element(titleFieldIn(window, "Tea notes")).not.toBeInTheDocument();

    await rowNamed(window, "Tea notes").dblClick();
    await expect.element(titleFieldIn(window, "Tea notes")).toHaveFocus();
    await userEvent.keyboard("Dropped by leaving");
    await messageBoxIn(window).click();

    await expect.element(rowNamed(window, "Tea notes")).toBeVisible();
    await expect.element(titleFieldIn(window, "Tea notes")).not.toBeInTheDocument();
    await expect.element(headIn(window)).toHaveTextContent("Tea notes");
    expect(await titleAtHost(host, sessionId())).toBe("Tea notes");
  });

  it("refuses an empty name: the old title stays and the frame says why", async () => {
    const { all, host, sessionId, window } = await sessionInWindow();
    await renamedByHost(host, all, sessionId(), "Tea notes");

    await rowNamed(window, "Tea notes").dblClick();
    await titleFieldIn(window, "Tea notes").fill("   ");
    await userEvent.keyboard("{Enter}");

    await expect
      .element(window.getByRole("alert"))
      .toHaveTextContent(text("problem.renameRefused.titleEmpty"));
    expect(rowIn(all, sessionId())?.title).toBe("Tea notes");
    await expect.element(headIn(window)).toHaveTextContent("Tea notes");
    expect(await titleAtHost(host, sessionId())).toBe("Tea notes");

    // A rename the Host takes afterwards ends what the frame said.
    await renameInMenu(window, "Tea notes");
    await titleFieldIn(window, "Tea notes").fill("Tea notes, kept");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => rowIn(all, sessionId())?.title).toBe("Tea notes, kept");
    // The list can tell the Host's new title before the Window has its rename's answer, which
    // is what ends the alert.
    await expect.poll(() => window.getByRole("alert").query()).toBeNull();
  });

  it("leaves a key that an input method takes while it composes to the composing, and saves with the Enter after it", async () => {
    const { all, host, sessionId, window } = await sessionInWindow();
    await renamedByHost(host, all, sessionId(), "Tea notes");
    await rowNamed(window, "Tea notes").dblClick();
    const field = titleFieldIn(window, "Tea notes");
    await field.fill("お茶");

    for (const key of ["Enter", "Escape"]) {
      field
        .element()
        .dispatchEvent(new KeyboardEvent("keydown", { key, isComposing: true, bubbles: true }));
    }

    await expect.element(field).toHaveFocus();
    await expect.element(field).toHaveValue("お茶");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => rowIn(all, sessionId())?.title).toBe("お茶");
  });

  it("a rename that does not reach the Host leaves the row as it was, and the frame says why", async () => {
    const { all, host, sessionId, window } = await sessionInWindow();
    await renamedByHost(host, all, sessionId(), "Tea notes");

    await commands.stopHost(host.url);
    await rowNamed(window, "Tea notes").dblClick();
    await titleFieldIn(window, "Tea notes").fill("Never arrives");
    await userEvent.keyboard("{Enter}");

    await expect
      .element(window.getByRole("alert"))
      .toMatchTextContent(text("problem.hostUnreachable", { detail: "" }));
    expect(rowIn(all, sessionId())?.title).toBe("Tea notes");
    await expect.element(headIn(window)).toHaveTextContent("Tea notes");
  });

  it("renames a Session while its Turn runs, and the answer goes on streaming to its end", async () => {
    const { all, playUntil, sessionId, shownAnswer, window } = await sessionInWindow();
    const message = await commands.recordedMessage();
    await sendIn(window, message);
    await playUntil(answerArriving);
    await expect.poll(shownAnswer).not.toBeNull();

    await renameInMenu(window, cutShort(message));
    await titleFieldIn(window, cutShort(message)).fill("Renamed while working");
    await userEvent.keyboard("{Enter}");

    await expect.poll(() => rowIn(all, sessionId())?.title).toBe("Renamed while working");
    await expect.element(headIn(window)).toHaveTextContent("Renamed while working");
    const midway = shownAnswer();
    const finished = await playUntil(turnEnded);
    await expect.poll(shownAnswer).not.toBe(midway);
    await expect
      .poll(() => shownText(shownAnswer()))
      .toBe(visibleText(textOfAnswer(finished.items)));
    expect(finished.turns[0]?.end?.reason).toBe("completed");
    expect(rowIn(all, sessionId())?.title).toBe("Renamed while working");
  });
});

interface ClipboardTakes {
  api: boolean;
  /** What comes of a text field's copy. */
  field: "writes" | "refuses" | "throws";
}

/**
 * Stands in for the page's clipboard, by the browser's API and by a text field's copy. Tells
 * what was taken and which commands the document was given, and leaves the computer's own
 * clipboard alone.
 */
const clipboardOf = (view: Window | null, takes: ClipboardTakes) => {
  if (view === null) {
    throw new Error("The Window's page is not there.");
  }
  const taken: Array<{ readonly by: "api" | "field"; readonly text: string }> = [];
  const given: Array<string> = [];
  Object.defineProperty(view.navigator.clipboard, "writeText", {
    value: async (written: string) => {
      if (!takes.api) {
        throw new DOMException("Write permission denied.", "NotAllowedError");
      }
      taken.push({ by: "api", text: written });
    },
  });
  Object.defineProperty(view.document, "execCommand", {
    value: (command: string) => {
      given.push(command);
      if (takes.field === "throws") {
        throw new TypeError("No copying here.");
      }
      const field = view.document.activeElement;
      if (
        command !== "copy" ||
        takes.field === "refuses" ||
        field === null ||
        !("value" in field)
      ) {
        return false;
      }
      taken.push({ by: "field", text: String(field.value) });
      return true;
    },
  });
  return { taken, given };
};

const menuControlIn = (window: FrameLocator, title: string) =>
  sidebarIn(window).getByRole("button", { name: text("frame.sessionMenu", { session: title }) });

const copyIdInMenu = async (window: FrameLocator, title: string) => {
  await menuControlIn(window, title).click();
  await window.getByRole("menuitem", { name: text("frame.copySessionId") }).click();
};

const idLinkedFrom = (row: Locator) =>
  sessionIdIn(new URL(row.element().getAttribute("href") ?? "", location.href).search);

// In the Shell's Window the API refuses: `refuseRequests` in programs/shell/src/safety.ts.
const waysToCopy = [
  { by: "api", takes: { api: true, field: "refuses" } },
  { by: "field", takes: { api: false, field: "writes" } },
] as const;

describe("copying a Session's ID", () => {
  it("stands in the row's menu between Rename and Delete", async () => {
    const { all, host, sessionId, window } = await sessionInWindow();
    await renamedByHost(host, all, sessionId(), "Tea notes");

    await menuControlIn(window, "Tea notes").click();

    await expect
      .poll(() =>
        window
          .getByRole("menuitem")
          .elements()
          .map((entry) => entry.textContent),
      )
      .toEqual([text("frame.rename"), text("frame.copySessionId"), text("frame.delete")]);
  });

  it.each(waysToCopy)(
    "hands the clipboard, by its $by, exactly the id the row's link names, closes the menu, returns the focus to the menu's control and shows no notice",
    async ({ by, takes }) => {
      const { all, host, sessionId, view, window } = await sessionInWindow();
      await renamedByHost(host, all, sessionId(), "Tea notes");
      const { taken } = clipboardOf(view(), takes);

      await copyIdInMenu(window, "Tea notes");

      await expect
        .poll(() => taken)
        .toEqual([{ by, text: idLinkedFrom(rowNamed(window, "Tea notes")) }]);
      expect(taken[0]?.text).toBe(sessionId());
      await expect.poll(() => window.getByRole("menu").query()).toBeNull();
      await expect.element(menuControlIn(window, "Tea notes")).toHaveFocus();
      await expect.poll(() => window.getByRole("alert").query()).toBeNull();
      await expect.poll(() => window.getByRole("status").query()).toBeNull();
    },
  );

  it.each(waysToCopy.flatMap((way) => ["{Enter}", " "].map((key) => ({ ...way, key }))))(
    "is reached with the arrow keys and chosen with '$key', by the clipboard's $by, and the focus is back on the menu's control",
    async ({ by, key, takes }) => {
      const { all, host, sessionId, view, window } = await sessionInWindow();
      await renamedByHost(host, all, sessionId(), "Tea notes");
      const { taken } = clipboardOf(view(), takes);
      const entry = window.getByRole("menuitem", { name: text("frame.copySessionId") });

      menuControlIn(window, "Tea notes").element().focus();
      await userEvent.keyboard("{Enter}");
      await expect
        .element(window.getByRole("menuitem", { name: text("frame.rename") }))
        .toHaveFocus();
      await userEvent.keyboard("{ArrowDown}");
      await expect.element(entry).toHaveFocus();
      await userEvent.keyboard(key);

      await expect.poll(() => taken).toEqual([{ by, text: sessionId() }]);
      await expect.poll(() => window.getByRole("menu").query()).toBeNull();
      await expect.element(menuControlIn(window, "Tea notes")).toHaveFocus();
    },
  );

  it("copies the id of a Session that is not open while its Turn runs, leaves the open one open and asks the Host nothing", async () => {
    const { address, all, host, inApp, inSite, view, window } = await twoSessionsInWindow();
    await sendIn(window, await commands.recordedMessage());
    await switchTo(window, "app");
    await playUntilIn(host, () => inSite)(answerArriving);
    await renamedByHost(host, all, inSite, "Working in site");
    await expect.poll(() => marksOf(all)[inSite]?.[0]).toBe("working");
    await expect.poll(() => rowIn(all, inApp)?.open).toBe(true);
    const { taken } = clipboardOf(view(), { api: false, field: "writes" });
    const askedBefore = shell.requests.length;

    await copyIdInMenu(window, "Working in site");

    await expect.poll(() => taken).toEqual([{ by: "field", text: inSite }]);
    await expect.poll(() => window.getByRole("menu").query()).toBeNull();
    await expect.element(menuControlIn(window, "Working in site")).toHaveFocus();
    await expect.poll(() => sessionIdIn(address())).toBe(inApp);
    await expect.poll(() => rowIn(all, inApp)?.open).toBe(true);
    await expect.poll(() => rowIn(all, inSite)?.open).toBe(false);
    await expect.poll(() => marksOf(all)[inSite]?.[0]).toBe("working");
    await renameInMenu(window, "Working in site");
    await titleFieldIn(window, "Working in site").fill("Renamed after the copy");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => rowIn(all, inSite)?.title).toBe("Renamed after the copy");
    expect(shell.requests.slice(askedBefore)).toEqual(["RenameSession"]);
  });

  it.each([{ field: "refuses" }, { field: "throws" }] as const)(
    "says that the id was not copied when the API refuses and the text field's copy $field, each time until it is dismissed",
    async ({ field }) => {
      const { all, host, sessionId, view, window } = await sessionInWindow();
      await renamedByHost(host, all, sessionId(), "Tea notes");
      const { given, taken } = clipboardOf(view(), { api: false, field });
      const alert = window.getByRole("alert");
      const fieldsBefore = all("textarea").length;

      for (const time of ["first", "second"]) {
        await copyIdInMenu(window, "Tea notes");
        await expect.element(alert, { message: time }).toHaveTextContent(text("problem.notCopied"));
        await expect.element(menuControlIn(window, "Tea notes")).toHaveFocus();
        await expect.poll(() => all("textarea").length).toBe(fieldsBefore);
        await alert.getByRole("button", { name: text("frame.dismiss") }).click();
        await expect.poll(() => alert.query()).toBeNull();
      }
      expect(given).toEqual(["copy", "copy"]);
      expect(taken).toEqual([]);
    },
  );

  it("leaves an alert standing when a copy works after it, of a copy that failed as of a refused rename, until it is dismissed", async () => {
    const { all, host, sessionId, view, window } = await sessionInWindow();
    await renamedByHost(host, all, sessionId(), "Tea notes");
    const takes: ClipboardTakes = { api: false, field: "refuses" };
    const { taken } = clipboardOf(view(), takes);
    const alert = window.getByRole("alert");
    const copyWorks = async (times: number) => {
      takes.field = "writes";
      await copyIdInMenu(window, "Tea notes");
      await expect.poll(() => taken.length).toBe(times);
      await expect.poll(() => window.getByRole("menu").query()).toBeNull();
      await expect.element(menuControlIn(window, "Tea notes")).toHaveFocus();
    };
    const dismiss = async () => {
      await alert.getByRole("button", { name: text("frame.dismiss") }).click();
      await expect.poll(() => alert.query()).toBeNull();
    };

    await copyIdInMenu(window, "Tea notes");
    await expect.element(alert).toHaveTextContent(text("problem.notCopied"));
    await copyWorks(1);
    await expect.element(alert).toHaveTextContent(text("problem.notCopied"));
    await dismiss();

    await renameInMenu(window, "Tea notes");
    await titleFieldIn(window, "Tea notes").fill("   ");
    await userEvent.keyboard("{Enter}");
    await expect.element(alert).toHaveTextContent(text("problem.renameRefused.titleEmpty"));
    await copyWorks(2);
    await expect.element(alert).toHaveTextContent(text("problem.renameRefused.titleEmpty"));
    await dismiss();
  });
});

/**
 * Moves the Host's clock in steps of 100 ms until the sidebar shows the Session's row no
 * more, as when its delete waits for its Turn to stop.
 */
const untilRowGone = async (
  host: RunningHost,
  all: (selector: string) => ReadonlyArray<Element>,
  sessionId: string,
) => {
  for (let step = 0; rowIn(all, sessionId) !== undefined; step += 1) {
    if (step === 600) {
      throw new Error(`The row of ${sessionId} was still there after a minute on the clock.`);
    }
    await commands.advanceClock(host.url, 100);
    await askHost(host, (client) => client.DescribeHost());
  }
};

const noSessionOpenIn = (window: FrameLocator) =>
  window.getByRole("main", { name: text("frame.mainArea") }).getByText(text("frame.noSessionOpen"));

describe("deleting a Session", () => {
  it("Delete in the row's menu asks first, with the Session's title, that it is removed from DM Bench for good and that the Harness's own conversation files stay, by the Harness's name; Cancel has the focus, and Cancel and Escape change nothing", async () => {
    const { all, host, sessionId, window } = await sessionInWindow();
    await renamedByHost(host, all, sessionId(), "Tea notes");
    const { name } = await harnessOf(host);

    const question = await deleteInMenu(window, "Tea notes");

    await expect.element(question.getByText(text("frame.deleteForGood"))).toBeVisible();
    await expect
      .element(question.getByText(text("frame.deleteHarnessFilesStay", { harness: name })))
      .toBeVisible();
    const cancel = question.getByRole("button", { name: text("frame.deleteCancel") });
    await expect.element(cancel).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => question.query()).toBeNull();
    await deleteInMenu(window, "Tea notes");
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => question.query()).toBeNull();
    expect(rowIn(all, sessionId())).toEqual({ title: "Tea notes", open: true });
    await expect.element(headIn(window)).toHaveTextContent("Tea notes");
    expect(await hostHolds(host, sessionId())).toBe(true);
  });

  it("Delete removes the open Session's row and opens the Session of the same Project with the newest activity, not a newer one of another Project; after a reload it is still gone", async () => {
    const { address, all, host, reload, sessionId, window } = await sessionInWindow();
    const deleted = sessionId();
    const [first, second, inSite] = await askHost(host, (client) =>
      Effect.gen(function* () {
        const inApp = yield* client.ProjectForFolder({ folder: app });
        const inOther = yield* client.ProjectForFolder({ folder: site });
        return [
          yield* client.StartSession({ projectId: inApp.id }),
          yield* client.StartSession({ projectId: inApp.id }),
          yield* client.StartSession({ projectId: inOther.id }),
        ];
      }),
    );
    if (first === undefined || second === undefined || inSite === undefined) {
      throw new Error("The Host started no Sessions.");
    }
    await renamedByHost(host, all, first.id, "First in app");
    await renamedByHost(host, all, second.id, "Second in app");
    await renamedByHost(host, all, deleted, "To be deleted");
    await expect
      .poll(() => sidebarOf(all).map((listed) => listed.sessions))
      .toEqual([[second.id, first.id, deleted], [inSite.id]]);

    await confirmDelete(await deleteInMenu(window, "To be deleted"));

    await expect.poll(() => rowIn(all, deleted)).toBeUndefined();
    await expect.poll(() => sessionIdIn(address())).toBe(second.id);
    await expect.element(headIn(window)).toHaveTextContent("Second in app");
    expect(rowIn(all, second.id)?.open).toBe(true);
    expect(sidebarOf(all).map((listed) => listed.sessions)).toEqual([
      [second.id, first.id],
      [inSite.id],
    ]);
    expect(await hostHolds(host, deleted)).toBe(false);
    await reload();
    await expect.element(headIn(window)).toHaveTextContent("Second in app");
    await expect.poll(() => sidebarOf(all).flatMap((listed) => listed.sessions)).toHaveLength(3);
    expect(rowIn(all, deleted)).toBeUndefined();
    await expect.element(window.getByRole("alert")).not.toBeInTheDocument();
  });

  it("deleting the last Session of a Project leaves the Project in the sidebar with no Session open, the main area says so, and a new Session can be started in it", async () => {
    const { all, host, sessionId, window } = await sessionInWindow();
    const deleted = sessionId();

    await confirmDelete(await deleteInMenu(window, text("frame.untitled")));

    await expect.element(noSessionOpenIn(window)).toBeVisible();
    expect(sidebarOf(all)).toEqual([{ name: "app", path: app, sessions: [] }]);
    await expect.element(messageBoxIn(window)).not.toBeInTheDocument();
    expect(await hostHolds(host, deleted)).toBe(false);
    await newSessionIn(window, "app").click();
    await expect.element(messageBoxIn(window)).toBeVisible();
    await expect.poll(() => sidebarOf(all)[0]?.sessions).toHaveLength(1);
    expect(sidebarOf(all)[0]?.sessions).not.toContain(deleted);
  });

  it("deletes a Session whose Turn runs, and the other Session's Turn goes on to its end", async () => {
    const { all, host, inApp, inSite, shownAnswer, window } = await twoSessionsInWindow();
    const message = await commands.recordedMessage();
    await sendIn(window, message);
    await switchTo(window, "app");
    await sendIn(window, message);
    await playUntilIn(host, () => inSite)(answerArriving);
    await renamedByHost(host, all, inSite, "Working in site");
    await expect.poll(() => marksOf(all)[inSite]?.[0]).toBe("working");

    await confirmDelete(await deleteInMenu(window, "Working in site"));
    await untilRowGone(host, all, inSite);

    expect(rowIn(all, inApp)?.open).toBe(true);
    const finished = await playUntilIn(host, () => inApp)(turnEnded);
    expect(finished.turns[0]?.end?.reason).toBe("completed");
    await expect
      .poll(() => shownText(shownAnswer()))
      .toBe(visibleText(textOfAnswer(finished.items)));
    expect(await hostHolds(host, inSite)).toBe(false);
    expect(sidebarOf(all)).toEqual([
      { name: "app", path: app, sessions: [inApp] },
      { name: "site", path: site, sessions: [] },
    ]);
  });

  it("closes a Session that another Client deletes while it is open here without a notice, and opens the next Session of its Project", async () => {
    const { address, all, host, sessionId, window } = await sessionInWindow();
    const deleted = sessionId();
    const [project] = await listOf(host);
    if (project === undefined) {
      throw new Error("The Host has no Project for app.");
    }
    const next = await askHost(host, (client) =>
      client.StartSession({ projectId: project.project.id }),
    );
    await renamedByHost(host, all, next.id, "The next one");
    setInFront(false);

    await askHost(host, (client) => client.DeleteSession({ sessionId: deleted }));

    await expect.poll(() => sessionIdIn(address())).toBe(next.id);
    await expect.element(headIn(window)).toHaveTextContent("The next one");
    expect(rowIn(all, deleted)).toBeUndefined();
    await expect.element(window.getByRole("alert")).not.toBeInTheDocument();
    await expect.element(window.getByRole("alertdialog")).not.toBeInTheDocument();
    expect(shell.notifications).toEqual([]);
  });

  it("does not open a Session that another Client deleted while the click on it waited its turn behind the folder picker", async () => {
    const { address, all, host, sessionId, window } = await sessionInWindow();
    const kept = sessionId();
    const [project] = await listOf(host);
    if (project === undefined) {
      throw new Error("The Host has no Project for app.");
    }
    const doomed = await askHost(host, (client) =>
      client.StartSession({ projectId: project.project.id }),
    );
    await renamedByHost(host, all, doomed.id, "Soon deleted");
    await renamedByHost(host, all, kept, "Kept open");
    const picker = Promise.withResolvers<void>();
    shell.picking = picker.promise;
    await pickFolderIn(window);
    await expect
      .element(sidebarIn(window).getByRole("button", { name: text("frame.pickFolder") }))
      .toBeDisabled();

    await rowNamed(window, "Soon deleted").click();
    await askHost(host, (client) => client.DeleteSession({ sessionId: doomed.id }));
    await expect.poll(() => rowIn(all, doomed.id)).toBeUndefined();
    picker.resolve();

    // A second pick, which waits its turn behind the click, tells when the click was taken.
    const pickButton = sidebarIn(window).getByRole("button", { name: text("frame.pickFolder") });
    await expect.element(pickButton).toBeEnabled();
    const askedBefore = shell.pickerAsked;
    await pickButton.click();
    await expect.poll(() => shell.pickerAsked).toBe(askedBefore + 1);
    await expect.element(pickButton).toBeEnabled();
    expect(sessionIdIn(address())).toBe(kept);
    await expect.element(headIn(window)).toHaveTextContent("Kept open");
    expect(rowIn(all, kept)?.open).toBe(true);
  });

  it("a delete that does not reach the Host leaves the row as it was, and the frame says why", async () => {
    const { all, host, sessionId, window } = await sessionInWindow();
    await renamedByHost(host, all, sessionId(), "Tea notes");

    await commands.stopHost(host.url);
    await confirmDelete(await deleteInMenu(window, "Tea notes"));

    await expect
      .element(window.getByRole("alert"))
      .toMatchTextContent(text("problem.hostUnreachable", { detail: "" }));
    expect(rowIn(all, sessionId())).toEqual({ title: "Tea notes", open: true });
    await expect.element(headIn(window)).toHaveTextContent("Tea notes");
  });
});

describe("the fault boundaries", () => {
  it("a child that throws in the sidebar shows the soft message with Retry there, while the open Session still takes a message; Retry draws the sidebar again once it no longer throws", async () => {
    shell.throwing = ["sidebar"];
    const { all, playUntil, window } = await sessionInWindow();

    await expect.element(window.getByText(text("fault.sidebar"))).toBeVisible();
    await expect.element(sidebarIn(window)).not.toBeInTheDocument();
    await sendIn(window, await commands.recordedMessage());
    await playUntil(turnEnded);
    await expect.element(answerIn(window)).toBeVisible();

    shell.throwing.splice(0);
    await window.getByRole("button", { name: text("fault.retry") }).click();

    await expect.element(sidebarIn(window)).toBeVisible();
    await expect.poll(() => all("[data-session]").length).toBe(1);
  });

  it("a child that throws in the main area shows the soft message with Retry there, while the sidebar still lists and opens Sessions; Retry draws it again", async () => {
    shell.throwing = ["mainArea"];
    const host = await startHost();
    const [first, second] = await startSessions(host, [app, site]);
    const { address, all, window } = openWindow(addressOf(await hostIdOf(host), first?.id ?? ""));

    await expect.element(window.getByText(text("fault.mainArea"))).toBeVisible();
    await expect.element(messageBoxIn(window)).not.toBeInTheDocument();
    await expect.poll(() => all("[data-session]").length).toBe(2);
    await rowOfProject(window, "site").click();
    await expect.poll(() => sessionIdIn(address())).toBe(second?.id);
    await expect.poll(() => rowIn(all, second?.id ?? "")?.open).toBe(true);

    shell.throwing.splice(0);
    await window.getByRole("button", { name: text("fault.retry") }).click();

    await expect.element(messageBoxIn(window)).toBeVisible();
    await expect.element(openProjectIn(window)).toHaveTextContent("site");
  });

  it("a child that throws in the diff panel shows the soft message with Retry and Close there, while the conversation beside it goes on; Close closes the panel, and Retry draws it again", async () => {
    shell.throwing = ["diffPanel"];
    const { all, playUntil, window } = await turnChangingFiles(
      { "a.txt": "a\n" },
      { write: { "a.txt": "a\nb\n" } },
    );

    await window.getByRole("button", { name: text("session.changes.show") }).click();

    await expect.element(panelIn(window).getByText(text("fault.diffPanel"))).toBeVisible();
    await expect
      .element(panelIn(window).getByRole("button", { name: text("fault.retry") }))
      .toBeVisible();
    await sendIn(window, await commands.recordedMessage());
    await playUntil(
      (saved) => saved.turns.length === 2 && saved.turns.every((turn) => turn.end !== null),
    );
    await expect.poll(() => all("[data-turn][data-state=ended]").length).toBe(2);
    await panelIn(window)
      .getByRole("button", { name: text("fault.close") })
      .click();
    await expect.poll(() => panelIn(window).query()).toBeNull();
    await expect.element(messageBoxIn(window)).toBeVisible();

    await changesCardIn(window, "1 file changed")
      .getByRole("button", { name: text("session.changes.show") })
      .click();
    await expect.element(panelIn(window).getByText(text("fault.diffPanel"))).toBeVisible();
    shell.throwing.splice(0);
    await panelIn(window)
      .getByRole("button", { name: text("fault.retry") })
      .click();

    await expect.poll(() => panelPartsOf(all)).toEqual(["a.txt true"]);
  });
});
