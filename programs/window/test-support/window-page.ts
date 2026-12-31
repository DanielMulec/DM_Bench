import { SessionId } from "@dm-bench/core/shapes";
import type { PermissionMode } from "@dm-bench/core/shapes";
import { text } from "@dm-bench/core/texts";
import { expect } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import type { FrameLocator, Locator } from "vite-plus/test/browser";

import { windowPagePath } from "./page-names.ts";

/**
 * Opens the Window's page. One opened `beside` is a second window of the same Host, which shares its
 * browser storage; it follows the Shell in place of the first one until that loads again.
 */
export const openWindow = (address = "", height = 600, { beside = false, width = "100%" } = {}) => {
  const frame = document.createElement("iframe");
  const testid = beside ? "window-beside" : "window";
  frame.src = `${windowPagePath}${address}`;
  frame.dataset["testid"] = testid;
  frame.style.width = width;
  frame.style.height = `${height}px`;
  if (beside) {
    document.body.append(frame);
  } else {
    document.body.replaceChildren(frame);
  }
  const window = page.frameLocator(page.getByTestId(testid));
  return {
    window,
    view: () => frame.contentWindow,
    address: () => frame.contentWindow?.location.search ?? "",
    items: () =>
      [...(frame.contentDocument?.querySelectorAll<HTMLElement>("[data-item-id]") ?? [])].map(
        (element) => ({
          id: element.dataset["itemId"],
          side: element.dataset["align"],
          text: element.textContent,
        }),
      ),
    all: (selector: string) => [...(frame.contentDocument?.querySelectorAll(selector) ?? [])],
    shownAnswer: () => {
      const answer = frame.contentDocument?.querySelector<HTMLElement>("[data-kind=AnswerText]");
      return answer === null || answer === undefined ? null : answer.innerText;
    },
    rows: () =>
      [
        ...(frame.contentDocument?.querySelectorAll<HTMLElement>(
          "[data-kind=Thinking], [data-kind=ToolCall], [data-kind=HarnessRequest]",
        ) ?? []),
      ].map((element) => ({
        id: element.dataset["itemId"],
        kind: element.dataset["kind"],
        state: element.dataset["state"],
        subagent: element.dataset["subagent"],
        text: element.innerText,
        visible: element.checkVisibility(),
      })),
    list: () =>
      frame.contentDocument?.querySelector<HTMLElement>(
        `[aria-label="${text("session.items")}"]`,
      ) ?? undefined,
    watchBubbles: () => {
      const seen: Array<ReadonlyArray<string>> = [];
      const observer = new MutationObserver(() => {
        const bubbles = [
          ...(frame.contentDocument?.querySelectorAll<HTMLElement>("[data-align=end]") ?? []),
        ].map((bubble) => `${bubble.dataset["state"]} ${bubble.dataset["itemId"]}`);
        if (bubbles.join() !== (seen.at(-1) ?? []).join()) {
          seen.push(bubbles);
        }
      });
      observer.observe(frame.contentDocument?.body ?? document.body, {
        subtree: true,
        childList: true,
        attributes: true,
      });
      return seen;
    },
    watchMarks: () => {
      const seen = new Set<string>();
      const observer = new MutationObserver(() => {
        for (const mark of frame.contentDocument?.querySelectorAll<HTMLElement>("[data-mark]") ??
          []) {
          seen.add(mark.dataset["mark"] ?? "");
        }
      });
      observer.observe(frame.contentDocument?.body ?? document.body, {
        subtree: true,
        childList: true,
        attributes: true,
      });
      return seen;
    },
    reload: () =>
      new Promise<void>((resolve) => {
        frame.addEventListener("load", () => resolve(), { once: true });
        frame.contentWindow?.location.reload();
      }),
  };
};

export const addressOf = (hostId: string, sessionId: string) =>
  `?${new URLSearchParams({ host: hostId, session: sessionId }).toString()}`;

export const app = "/Users/someone/code/app";

export const site = "/Users/someone/code/site";

/** Picks a folder in the empty state, or, once there is a Project, in the sidebar. */
export const pickFolderIn = (window: FrameLocator) =>
  window.getByRole("button", { name: text("frame.pickFolder") }).click();

export const openProjectIn = (window: FrameLocator) =>
  window.getByRole("heading", { name: text("frame.openProject") });

export const sidebarIn = (window: FrameLocator) =>
  window.getByRole("navigation", { name: text("frame.sidebar") });

export const newSessionIn = (window: FrameLocator, project: string) =>
  sidebarIn(window).getByRole("button", { name: text("frame.newSessionIn", { project }) });

export const messageBoxIn = (window: FrameLocator) =>
  window.getByRole("textbox", { name: text("session.messageBox") });

export const pickerIn = (window: FrameLocator, option: string) =>
  window.getByRole("button", {
    name: new RegExp(`^${text("session.option.picked", { option, value: "" })}`, "u"),
  });

export const permissionModeIn = (window: FrameLocator) =>
  pickerIn(window, text("session.permissionMode"));

export const pickedIn = (option: string, value: string) =>
  text("session.option.picked", { option, value });

export const modePicked = (mode: PermissionMode) =>
  pickedIn(text("session.permissionMode"), text(`session.permissionMode.${mode}`));

export const pickIn = async (window: FrameLocator, picker: Locator, value: string) => {
  await picker.click();
  await window.getByRole("menuitemradio", { name: value, exact: true }).click();
};

export const planSwitchIn = (window: FrameLocator) =>
  window.getByRole("switch", { name: text("session.plan") });

/**
 * The Markdown of an answer as a reader sees it once drawn, without signs, spaces and the targets of
 * links, and without HTML that the cleaner takes out with its content.
 */
export const visibleText = (markdown: string) =>
  markdown
    .replaceAll(/<script[\s\S]*?<\/script>/gu, "")
    .replaceAll(/<[^>]*>/gu, "")
    .replaceAll(/\]\([^)]*\)?/gu, "")
    .replaceAll(/[\s#*_|[\]`-]/gu, "");

export const shownText = (shown: string | null) => (shown === null ? null : visibleText(shown));

export const sendIn = async (window: FrameLocator, text: string) => {
  await messageBoxIn(window).fill(text);
  await userEvent.keyboard("{Enter}");
};

export const sessionIdIn = (address: string) =>
  SessionId.make(new URLSearchParams(address).get("session") ?? "");

export const answerIn = (window: FrameLocator) =>
  window
    .getByRole("region", { name: text("session.items") })
    .getByRole("heading", { name: "Teas" });

export const regionIn = (window: FrameLocator) =>
  window.getByRole("region", { name: text("session.items") });

export const sendButtonIn = (window: FrameLocator) =>
  window.getByRole("button", { name: text("session.send") });

export const stopButtonIn = (window: FrameLocator) =>
  window.getByRole("button", { name: text("session.stop") });

export const requestCardIn = (window: FrameLocator) =>
  window.getByRole("region", { name: text("session.request") });

export const buttonIn = (window: FrameLocator, name: Parameters<typeof text>[0]) =>
  window.getByRole("button", { name: text(name), exact: true });

export const turnIn = (window: FrameLocator) =>
  window.getByRole("region", { name: text("session.items") });

export const fromTheEndOf = (scroller: HTMLElement | undefined) =>
  scroller === undefined ? 0 : scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;

export const scrollRangeOf = (scroller: HTMLElement | undefined) =>
  scroller === undefined ? 0 : scroller.scrollHeight - scroller.clientHeight;

export const scrollListTo = (scroller: HTMLElement | undefined, top: number) => {
  if (scroller !== undefined) {
    scroller.scrollTop = top;
    scroller.dispatchEvent(new Event("scroll"));
  }
};

export const noticesIn = (all: (selector: string) => ReadonlyArray<Element>) =>
  all("[data-stop-reason]").map((notice) => ({
    stop: notice.getAttribute("data-stop-reason"),
    texts: [...notice.querySelectorAll("p, pre")].map((part) => part.textContent),
  }));

export const nextMessageLine = (mode: PermissionMode) =>
  text("session.permissionMode.nextMessage", { mode: text(`session.permissionMode.${mode}`) });

export const bubbleOf = (id: string | undefined) =>
  document
    .querySelector<HTMLIFrameElement>("[data-testid=window]")
    ?.contentDocument?.querySelector<HTMLElement>(`[data-align=end][data-item-id="${id ?? ""}"]`) ??
  undefined;

/** Once the page has drawn twice more, so that what it was told by then shows. */
export const afterTwoFrames = (page: Window | null) =>
  new Promise<void>((drawn) => {
    page?.requestAnimationFrame(() => page.requestAnimationFrame(() => drawn()));
  });

export const slashMenuIn = (window: FrameLocator) =>
  window.getByRole("listbox", { name: text("session.slashCommands") });

export const menuRowsIn = (all: (selector: string) => ReadonlyArray<Element>) => {
  const rows = all("[role=option]");
  return {
    names: rows.map((row) => row.querySelector("span")?.textContent ?? ""),
    active: rows.findIndex((row) => row.getAttribute("aria-selected") === "true"),
  };
};

export const sidebarOf = (all: (selector: string) => ReadonlyArray<Element>) =>
  all("[data-project]").map((project) => {
    const label = project.querySelector("span");
    return {
      name: label?.textContent,
      path: label?.getAttribute("title"),
      sessions: [...project.querySelectorAll<HTMLElement>("[data-session]")].map(
        (row) => row.dataset["session"],
      ),
    };
  });

export const rowIn = (all: (selector: string) => ReadonlyArray<Element>, sessionId: string) => {
  const row = all(`[data-session="${sessionId}"]`)[0];
  return row === undefined
    ? undefined
    : {
        title: row.querySelector("[data-title]")?.textContent,
        open: row.getAttribute("aria-current") === "page",
      };
};

export const headIn = (window: FrameLocator) =>
  window.getByRole("banner").getByRole("heading", { level: 1 });

export const cutShort = (message: string) => {
  const collapsed = message.replaceAll(/\s+/gu, " ").trim();
  return collapsed.length <= 50 ? collapsed : `${collapsed.slice(0, 50).trimEnd()}…`;
};

export const rowOfProject = (window: FrameLocator, project: string) =>
  sidebarIn(window).getByRole("list", { name: project }).getByRole("link");

export const markOfProject = (
  window: FrameLocator,
  project: string,
  mark:
    | "frame.mark.working"
    | "frame.mark.waitingForUser"
    | "frame.mark.failed"
    | "frame.mark.finishedUnread",
) => rowOfProject(window, project).getByRole("img", { name: text(mark), exact: true });

export const marksOf = (all: (selector: string) => ReadonlyArray<Element>) => {
  const marks: Record<string, ReadonlyArray<string | null | undefined>> = {};
  for (const row of all("[data-session]")) {
    const mark = row.querySelector<HTMLElement>("[data-mark]");
    if (mark !== null) {
      marks[row.getAttribute("data-session") ?? ""] = [
        mark.dataset["mark"],
        mark.getAttribute("aria-label"),
        mark.getAttribute("title"),
      ];
    }
  }
  return marks;
};

export const switchTo = async (window: FrameLocator, project: string) => {
  await rowOfProject(window, project).click();
  await expect.element(openProjectIn(window)).toHaveTextContent(project);
};

export const titleFieldIn = (window: FrameLocator, title: string) =>
  sidebarIn(window).getByRole("textbox", { name: text("frame.renameField", { session: title }) });

export const renameInMenu = async (window: FrameLocator, title: string) => {
  await sidebarIn(window)
    .getByRole("button", { name: text("frame.sessionMenu", { session: title }) })
    .click();
  await window.getByRole("menuitem", { name: text("frame.rename") }).click();
};

export const deleteInMenu = async (window: FrameLocator, title: string) => {
  await sidebarIn(window)
    .getByRole("button", { name: text("frame.sessionMenu", { session: title }) })
    .click();
  await window.getByRole("menuitem", { name: text("frame.delete") }).click();
  const question = window.getByRole("alertdialog", {
    name: text("frame.deleteQuestion", { session: title }),
  });
  await expect.element(question).toBeVisible();
  return question;
};

export const confirmDelete = (question: ReturnType<FrameLocator["getByRole"]>) =>
  question.getByRole("button", { name: text("frame.deleteConfirm") }).click();

export const settingsPageIn = (
  window: FrameLocator,
  title: "frame.settings" | "frame.projectSettings" = "frame.settings",
) => window.getByRole("main", { name: text(title) });

export const openSettingsIn = async (window: FrameLocator) => {
  await sidebarIn(window)
    .getByRole("button", { name: text("frame.settings") })
    .click();
  await expect.element(settingsPageIn(window)).toBeVisible();
};

export const notificationsSwitchIn = (window: FrameLocator) =>
  settingsPageIn(window).getByRole("switch", { name: text("settings.notifications") });

export const expectSwitchShows = async (window: FrameLocator, on: boolean) => {
  const shown = notificationsSwitchIn(window);
  if (on) {
    await expect.element(shown).toBeChecked();
  } else {
    await expect.element(shown).not.toBeChecked();
  }
  await expect.element(shown).toHaveAccessibleDescription(text("settings.notifications.about"));
};

export const changesCardIn = (window: FrameLocator, files: string | RegExp) =>
  window.getByRole("region", { name: files });

export const panelIn = (window: FrameLocator) =>
  window.getByRole("complementary", { name: text("session.changes.panel") });

export const panelPartsOf = (all: (selector: string) => ReadonlyArray<Element>) =>
  all("aside [data-file]").map(
    (part) =>
      `${part.getAttribute("data-file")} ${part.querySelector("button")?.getAttribute("aria-expanded")}`,
  );

export const tasksDockIn = (window: FrameLocator) =>
  window.getByRole("region", { name: text("session.backgroundTasks") });

/** The head of the docked list, which folds and opens it; it comes before every Stop. */
export const tasksDockLineIn = (window: FrameLocator) =>
  tasksDockIn(window).getByRole("button").first();

/**
 * The rows of the opened list of Background Tasks, each as its state and the texts it shows
 * after its icon.
 */
export const tasksListedIn = (all: (selector: string) => ReadonlyArray<Element>) =>
  all("[data-background-task]").map((row) =>
    [
      row.getAttribute("data-background-task"),
      ...[...row.children].slice(1).map((part) => part.textContent),
    ].join(" | "),
  );
