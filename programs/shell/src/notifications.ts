import { isSystemNotification } from "@dm-bench/core/client";
import type { SystemNotification } from "@dm-bench/core/client";
import { app, ipcMain, Notification } from "electron";
import type { BrowserWindow } from "electron";

import { channelMessages } from "./channel-names.ts";
import { assertFromInterface } from "./safety.ts";

// Electron tells no click on a notification it no longer holds (#60).
const newestNotificationsKept = 32;

/** Shows the Window and brings it to the front, also from behind another app. */
export const bringToFront = (window: BrowserWindow): void => {
  if (window.isMinimized()) {
    window.restore();
  }
  window.show();
  app.focus({ steal: true });
  window.focus();
};

/**
 * Shows the system notifications the Window's page asks for, acting on neither their text nor
 * their tag; a click shows the Window, brings it to the front and hands the tag to the page.
 * Unless `visible`, it logs what it would have shown; where the system forbids it, none shows.
 */
export const showNotifications = (options: {
  readonly window: BrowserWindow;
  /**
   * Whether the Shell was started with its Window shown, unlike a hidden Development Copy;
   * hiding the Window later does not change it.
   */
  readonly visible: boolean;
  readonly report: (line: string) => void;
}): void => {
  const { report, visible, window } = options;
  const kept = new Set<Notification>();
  const letGo = (notification: Notification) => kept.delete(notification);

  const clicked = (tag: string) => {
    if (window.isDestroyed()) {
      return;
    }
    bringToFront(window);
    window.webContents.send(channelMessages.notificationClicked, tag);
  };

  const show = ({ body, tag, title }: SystemNotification) => {
    if (!visible) {
      report(
        `would show a notification, and shows none with the Window hidden: ${JSON.stringify({ title, body, tag })}.`,
      );
      return;
    }
    if (!Notification.isSupported()) {
      return;
    }
    const notification = new Notification({ title, body });
    kept.add(notification);
    for (const old of [...kept].slice(0, Math.max(0, kept.size - newestNotificationsKept))) {
      letGo(old);
      old.close();
    }
    // A closed notification can still wait in the system's list, and be clicked there (#60).
    notification.on("click", () => {
      letGo(notification);
      clicked(tag);
    });
    notification.on("failed", (_event, error) => {
      letGo(notification);
      report(`a notification was not shown: ${error}`);
    });
    notification.show();
  };

  ipcMain.handle(channelMessages.showNotification, (event, told: unknown) => {
    assertFromInterface(event, window);
    if (!isSystemNotification(told)) {
      throw new Error("The page asked for a notification of the wrong form.");
    }
    show(told);
  });
};
