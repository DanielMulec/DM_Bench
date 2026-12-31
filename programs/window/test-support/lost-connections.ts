import { text } from "@dm-bench/core/texts";
import { expect } from "vite-plus/test";
import type { FrameLocator } from "vite-plus/test/browser";

import { passTime } from "./page-clock.ts";
import { shell } from "./shell-state.ts";

export const timesAsked = (name: string) => shell.requests.filter((sent) => sent === name).length;

/** Passes the page's wait for the Host's answer, up to its last moment and then to its end. */
export const passTheWait = async (whileItLasts: () => Promise<void> | void = () => {}) => {
  await expect.poll(() => shell.longTimers.size).toBe(1);
  await passTime(29_999);
  await whileItLasts();
  await passTime(1);
};

/** Has the page's connection closed, and waits until the page follows the Session on a new one. */
export const loseConnection = async () => {
  const opened = timesAsked("OpenSession");
  shell.socket?.close();
  await expect.poll(() => timesAsked("OpenSession"), { timeout: 5000 }).toBeGreaterThan(opened);
};

/** Has the page lose its connection, and find no other one as it dials again. */
export const cutOff = async (cut: () => Promise<void> | void = () => shell.socket?.close()) => {
  const { socket } = shell;
  shell.unreachable = true;
  await cut();
  await expect.poll(() => shell.socket !== socket, { timeout: 5000 }).toBe(true);
};

/** Has the request of that name lost on its way, so that no answer to it comes. */
export const loseOnItsWay = (name: string) => {
  shell.held = "Exit";
  shell.trouble = { name, what: "lost", times: 1 };
};

export const expectNotAskedAgain = async (name: string) => {
  await expect.poll(() => timesAsked(name)).toBe(1);
  await loseConnection();
  await loseConnection();
  expect(timesAsked(name)).toBe(1);
};

/** Has the Host carry the request of that name out, with its answer lost and no other connection to be had. */
export const loseItsAnswer = (name: string) => {
  shell.unreachable = true;
  shell.trouble = { name, what: "closesAfter", times: 1 };
};

export const expectAlertUntilConnected = async (
  window: FrameLocator,
  said:
    | "session.notStopped.unreachable"
    | "session.notAnswered.unreachable"
    | "session.notChanged.unreachable",
  isDone: () => Promise<boolean>,
) => {
  await expect.element(window.getByRole("alert")).toHaveTextContent(text(said));
  await expect.poll(isDone).toBe(true);
  await expect.element(window.getByRole("alert")).toBeVisible();
  shell.unreachable = false;
  await expect.element(window.getByRole("alert")).not.toBeInTheDocument();
};
