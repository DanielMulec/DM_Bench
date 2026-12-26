/**
 * The Window's journeys: the Window's page in real Chromium, connected to a real Host on a
 * throwaway Data Folder. The one stand-in is the Shell's channel, which names the Host
 * and answers the folder picker with the folders a test chose.
 */
import { connectToHost, shellChannelName } from "@dm-bench/core/client";
import type { HostClient, ShellChannel } from "@dm-bench/core/client";
import { text } from "@dm-bench/core/texts";
import { Effect, Redacted } from "effect";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { commands, page } from "vite-plus/test/browser";
import type { FrameLocator } from "vite-plus/test/browser";

import type { RunningHost } from "../test-support/hosts.ts";
import { installShellName, windowPagePath } from "../test-support/page-names.ts";

declare module "vite-plus/test/browser" {
  interface BrowserCommands {
    startHost: (dataFolder?: string) => Promise<RunningHost>;
    stopHost: (url: string) => Promise<void>;
    endHosts: () => Promise<void>;
  }
}

// The stand-in for the Shell's channel.
const shell: {
  host: RunningHost | undefined;
  picks: Array<string>;
  pickerBreaks: boolean;
} = { host: undefined, picks: [], pickerBreaks: false };
const standIn: ShellChannel = {
  hostAddress: async () => {
    if (shell.host === undefined) {
      throw new Error("No Host is running.");
    }
    return { url: shell.host.url, access: shell.host.access };
  },
  pickFolder: async () => {
    if (shell.pickerBreaks) {
      throw new Error("The picker broke.");
    }
    return shell.picks.shift() ?? null;
  },
};
Reflect.set(globalThis, installShellName, (child: Window) => {
  Reflect.set(child, shellChannelName, standIn);
});

const startHost = async (dataFolder?: string) => {
  shell.host = await commands.startHost(dataFolder);
  return shell.host;
};

afterEach(async () => {
  document.body.replaceChildren();
  shell.host = undefined;
  shell.picks = [];
  shell.pickerBreaks = false;
  await commands.endHosts();
});

// Opens the Window's page in a frame of the test's page, at the address given.
const openWindow = (address = "") => {
  const frame = document.createElement("iframe");
  frame.src = `${windowPagePath}${address}`;
  frame.dataset["testid"] = "window";
  frame.style.width = "100%";
  frame.style.height = "600px";
  document.body.replaceChildren(frame);
  const window = page.frameLocator(page.getByTestId("window"));
  return {
    window,
    /** The query of the page's address. */
    address: () => frame.contentWindow?.location.search ?? "",
    /** Reloads the page and waits until the new page has loaded. */
    reload: () =>
      new Promise<void>((resolve) => {
        frame.addEventListener("load", () => resolve(), { once: true });
        frame.contentWindow?.location.reload();
      }),
  };
};

// Asks the Host as a Client does, over the same connection code the Window uses.
const askHost = <A, E>(host: RunningHost, ask: (client: HostClient) => Effect.Effect<A, E>) =>
  Effect.runPromise(
    Effect.scoped(
      Effect.flatMap(connectToHost({ url: host.url, access: Redacted.make(host.access) }), ask),
    ),
  );

const sessionsOf = async (host: RunningHost) =>
  (await askHost(host, (client) => client.ListProjects())).map(({ project, sessions }) => ({
    folder: project.folder,
    sessions: sessions.map((session) => session.id),
  }));

const hostIdOf = async (host: RunningHost) =>
  (await askHost(host, (client) => client.DescribeHost())).id;

const startSessions = (host: RunningHost, folders: ReadonlyArray<string>) =>
  askHost(host, (client) =>
    Effect.forEach(folders, (folder) =>
      Effect.flatMap(client.ProjectForFolder({ folder }), (project) =>
        client.StartSession({ projectId: project.id }),
      ),
    ),
  );

const addressOf = (hostId: string, sessionId: string) =>
  `?${new URLSearchParams({ host: hostId, session: sessionId }).toString()}`;

const app = "/Users/someone/code/app";
const site = "/Users/someone/code/site";

const pickFolderIn = (window: FrameLocator) =>
  window.getByRole("button", { name: text("frame.pickFolder") }).click();

const openProjectIn = (window: FrameLocator) =>
  window.getByRole("heading", { name: text("frame.openProject") });

describe("the Window", () => {
  it("shows the empty state with one offer, picking a folder, when the Host has no Project", async () => {
    await startHost();

    const { window } = openWindow();

    await expect
      .element(window.getByRole("button", { name: text("frame.pickFolder") }))
      .toBeVisible();
    expect(window.getByRole("button").all()).toHaveLength(1);
  });

  it("makes the picked folder a Project and opens a new Session in it, with an empty main area", async () => {
    const host = await startHost();
    const { address, window } = openWindow();

    shell.picks = [app];
    await pickFolderIn(window);

    await expect.element(openProjectIn(window)).toHaveTextContent("app");
    await expect
      .element(window.getByRole("main", { name: text("frame.mainArea") }))
      .toBeEmptyDOMElement();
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

  it("starts another Session in the open Project with the control for a new Session, and opens it", async () => {
    const host = await startHost();
    const { address, window } = openWindow();
    shell.picks = [app];
    await pickFolderIn(window);
    await expect.element(openProjectIn(window)).toHaveTextContent("app");
    const first = address();

    await window.getByRole("button", { name: text("frame.newSession") }).click();

    await expect.poll(address).not.toBe(first);
    const projects = await sessionsOf(host);
    expect(projects.map((project) => project.folder)).toEqual([app]);
    expect(projects[0]?.sessions).toHaveLength(2);
    expect(address()).toBe(addressOf(await hostIdOf(host), projects[0]?.sessions[1] ?? ""));
    await expect.element(openProjectIn(window)).toHaveTextContent("app");
  });

  it("shows the Session its address names, also after a reload, though another changed later", async () => {
    const host = await startHost();
    const [older] = await startSessions(host, [app, site]);
    const named = addressOf(await hostIdOf(host), older?.id ?? "");

    const { address, reload, window } = openWindow(named);
    await expect.element(openProjectIn(window)).toHaveTextContent("app");
    await reload();

    await expect.element(openProjectIn(window)).toHaveTextContent("app");
    expect(address()).toBe(named);
  });

  it("opens the Session that changed last when its address names none, also after a fresh start", async () => {
    const host = await startHost();
    const sessions = await startSessions(host, [app, site, app]);
    const hostId = await hostIdOf(host);
    const latest = addressOf(hostId, sessions[2]?.id ?? "");

    const first = openWindow();
    await expect.element(openProjectIn(first.window)).toHaveTextContent("app");
    expect(first.address()).toBe(latest);

    await commands.stopHost(host.url);
    await startHost(host.dataFolder);
    const again = openWindow();

    await expect.element(openProjectIn(again.window)).toHaveTextContent("app");
    expect(again.address()).toBe(latest);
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
