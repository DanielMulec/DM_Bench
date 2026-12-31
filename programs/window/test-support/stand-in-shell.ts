import { shellChannelName } from "@dm-bench/core/client";
import type { ShellChannel, SystemNotification } from "@dm-bench/core/client";
import { surfacesThrowingName } from "@dm-bench/ui/error-boundary";
import { afterEach, expect, vi } from "vite-plus/test";
import { commands } from "vite-plus/test/browser";

import "./browser-commands.ts";
import { showHostLogOnFailure } from "./host-log.ts";
import type { HostOptions } from "./hosts.ts";
import { putLongTimersOnTheTestClock, stopLongTimers } from "./page-clock.ts";
import { installShellName } from "./page-names.ts";
import { holdingStreams, namesByRpcId } from "./page-socket.ts";
import { shell } from "./shell-state.ts";
import type { RequestSent } from "./shell-state.ts";

/** Says whether the Window is visible and in front, as the Shell tells the page. */
export const setInFront = (inFront: boolean) => {
  shell.inFront = inFront;
  for (const listener of shell.following) {
    listener(inFront);
  }
};

/** As the Shell hands a click on: the Window comes to the front before the page hears of it. */
export const clickNotification = (notification: SystemNotification) => {
  setInFront(true);
  for (const listener of shell.clicking) {
    listener(notification.tag);
  }
};

const standIn: ShellChannel = {
  hostAddress: async () => {
    if (shell.host === undefined) {
      throw new Error("No Host is running.");
    }
    return { url: shell.host.url, access: shell.host.access };
  },
  pickFolder: async () => {
    shell.pickerAsked += 1;
    await shell.picking;
    if (shell.pickerBreaks) {
      throw new Error("The picker broke.");
    }
    return shell.picks.shift() ?? null;
  },
  followWindowInFront: (listener) => {
    shell.following.add(listener);
    listener(shell.inFront);
    return () => {
      shell.following.delete(listener);
    };
  },
  showNotification: async (notification) => {
    shell.notifications.push(notification);
    await shell.showing;
  },
  followNotificationClicks: (listener) => {
    shell.clicking.add(listener);
    return () => {
      shell.clicking.delete(listener);
    };
  },
};

const forgetListenersOfThePageBefore = () => {
  shell.following.clear();
  shell.clicking.clear();
};

const turnStorageOff = (page: Window) => {
  for (const storage of ["localStorage", "indexedDB"]) {
    Object.defineProperty(page, storage, {
      get: () => {
        throw new DOMException("The storage is turned off.", "SecurityError");
      },
    });
  }
};

Reflect.set(globalThis, installShellName, (child: Window & typeof globalThis) => {
  forgetListenersOfThePageBefore();
  Reflect.set(child, shellChannelName, standIn);
  Reflect.set(child, surfacesThrowingName, shell.throwing);
  child.WebSocket = holdingStreams(child.WebSocket);
  putLongTimersOnTheTestClock(child);
  child.document.addEventListener("securitypolicyviolation", (event) => {
    shell.refused.push(`${event.violatedDirective} ${event.disposition}`);
  });
  new MutationObserver((records) => {
    for (const record of records) {
      for (const node of record.addedNodes) {
        shell.styleElements += node.nodeName === "STYLE" ? 1 : 0;
      }
    }
  }).observe(child.document, { childList: true, subtree: true });
  if (shell.storageBreaks) {
    turnStorageOff(child);
  }
});

export const startHost = async (options?: HostOptions) => {
  shell.host = await commands.startHost(options);
  return shell.host;
};

afterEach(async (test) => {
  showHostLogOnFailure(test);
  const { styleElements } = shell;
  vi.restoreAllMocks();
  shell.styleElements = 0;
  document.body.replaceChildren();
  const refused = shell.refused.splice(0);
  shell.host = undefined;
  shell.picks = [];
  shell.pickerBreaks = false;
  shell.inFront = true;
  shell.following.clear();
  shell.notifications = [];
  shell.clicking.clear();
  shell.showing = Promise.resolve();
  shell.storageBreaks = false;
  shell.held = undefined;
  shell.heldMessages = [];
  shell.besideItsItems = undefined;
  shell.messagesOnTheirWay = undefined;
  namesByRpcId.clear();
  shell.requests = [];
  const requestIds = shell.requestIds.splice(0);
  shell.benchChanges = [];
  shell.socket = undefined;
  shell.unreachable = false;
  shell.trouble = undefined;
  shell.closeHeard = "atOnce";
  shell.heldClose = undefined;
  stopLongTimers();
  localStorage.clear();
  shell.picking = Promise.resolve();
  shell.pickerAsked = 0;
  shell.throwing = [];
  await commands.endHosts();
  // The journeys serve the page under the Shell's style policy (#63).
  expect({ refused, styleElements }).toEqual({
    refused: [],
    styleElements: 0,
  });
  expectIdsOfTheirOwn(requestIds);
});

export const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

/** Each request carries a UUID that no other one carries; one sent again unchanged is the same one. */
export const expectIdsOfTheirOwn = (sent: ReadonlyArray<RequestSent>) => {
  const distinct = new Map(sent.map((request) => [`${request.name} ${request.asked}`, request.id]));
  expect(sent.filter(({ id }) => !uuid.test(id))).toEqual([]);
  expect(new Set(distinct.values()).size).toBe(distinct.size);
};
