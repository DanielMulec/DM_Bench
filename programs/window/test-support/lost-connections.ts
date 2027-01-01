import { text } from "@dm-bench/core/texts";
import { expect } from "vite-plus/test";
import type { FrameLocator } from "vite-plus/test/browser";

import { passTime } from "./page-clock.ts";
import { shell } from "./shell-state.ts";

export const timesAsked = (name: string) => shell.requests.filter((sent) => sent === name).length;

export const passTheWait = async (whileItLasts: () => void = () => {}) => {
  await expect.poll(() => shell.longTimers.size).toBe(1);
  await passTime(29_999);
  whileItLasts();
  await passTime(1);
};

export const loseConnection = async () => {
  const opened = timesAsked("OpenSession");
  shell.socket?.close();
  await expect.poll(() => timesAsked("OpenSession"), { timeout: 5000 }).toBeGreaterThan(opened);
};

export const cutOff = async (cut: () => Promise<void> | void = () => shell.socket?.close()) => {
  const { socket } = shell;
  shell.unreachable = true;
  await cut();
  await expect.poll(() => shell.socket !== socket, { timeout: 5000 }).toBe(true);
};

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
