import { text } from "@dm-bench/core/texts";
import { expect } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import type { FrameLocator } from "vite-plus/test/browser";

import { shell } from "./shell-state.ts";
import { messageBoxIn } from "./window-page.ts";

/** The rows of the opened queue, each as its state and the first line it shows. */
export const queuedRowsIn = (all: (selector: string) => ReadonlyArray<Element>) =>
  all("[data-queued]").map((row) => ({
    state: row.getAttribute("data-state"),
    line: row.querySelector("p")?.textContent,
  }));

export const queueIn = (window: FrameLocator) =>
  window.getByRole("region", { name: text("session.queue") });

export const messagesSent = () => shell.requestIds.filter(({ name }) => name === "SendMessage");

/** Whether each message the page sent says that the user chose to queue it. */
export const choicesToQueueSent = () =>
  messagesSent().map(({ asked }) => {
    const message: unknown = JSON.parse(asked);
    return (
      typeof message === "object" &&
      message !== null &&
      "queue" in message &&
      message.queue === true
    );
  });

export const expectEnterSays = (
  window: FrameLocator,
  says: `session.messageBox.${"enterSends" | "enterQueues" | "waits"}`,
) => expect.element(messageBoxIn(window)).toHaveAttribute("placeholder", text(says));

export const commandEnter = "{Meta>}{Enter}{/Meta}";

export const queuedRowIn = (window: FrameLocator, message: string) =>
  queueIn(window).getByRole("listitem").filter({ hasText: message });

export type RowControl = "sendNow" | "edit" | "remove" | "moveUp" | "moveDown" | "cancelEdit";

export const rowControlIn = (window: FrameLocator, message: string, control: RowControl) =>
  queuedRowIn(window, message).getByRole("button", {
    name: text(`session.queue.${control}`),
    exact: true,
  });

export const waysToUse = [
  {
    way: "by pointer",
    use: async (window: FrameLocator, message: string, control: RowControl) => {
      await userEvent.hover(queuedRowIn(window, message));
      await rowControlIn(window, message, control).click();
    },
  },
  {
    way: "by keyboard",
    use: async (window: FrameLocator, message: string, control: RowControl) => {
      const element = rowControlIn(window, message, control);
      await expect.element(element).toBeEnabled();
      element.element().focus();
      await userEvent.keyboard("{Enter}");
    },
  },
] as const;

export const [byPointer] = waysToUse;

export const linesIn = (all: (selector: string) => ReadonlyArray<Element>) =>
  queuedRowsIn(all).map(({ line }) => line);

export const queueHeadIn = (window: FrameLocator, reads: "queued" | "paused") =>
  queueIn(window).getByRole("button", { name: text(`session.queue.${reads}`), exact: true });

export const noticeIn = (
  window: FrameLocator,
  notice:
    | "alreadySent"
    | "notQueued"
    | "someAlreadySent"
    | "clearedEditKept"
    | "someAlreadySentEditKept"
    | "waitsInFront"
    | "waitsInPausedFront"
    | "editedOneSent"
    | "editKept"
    | "editDropped",
) => window.getByText(text(`session.queue.notice.${notice}`), { exact: true });

export const requestsNamed = (name: string) =>
  shell.requestIds.filter((sent) => sent.name === name);
