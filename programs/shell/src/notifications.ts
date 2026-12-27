/**
 * System notifications for the Window's page: the page asks for one with a title, a body and
 * a tag it made, and the Shell shows it through Electron's own notification, learning a text
 * to show and a tag to hand back, and acting on neither. A click shows the Window and brings
 * it to the front, and then hands the tag to the page. A Shell whose Window is hidden, as a
 * hidden Development Copy, shows none: it writes what it would have shown to its log. When
 * the system does not let the Shell notify, nothing is shown.
 */
import { isSystemNotification } from "@dm-bench/core/client";
import type { SystemNotification } from "@dm-bench/core/client";
import { app, ipcMain, Notification } from "electron";
import type { BrowserWindow } from "electron";

import { channelMessages } from "./channel-names.ts";
import { assertFromInterface } from "./safety.ts";

/**
 * How many shown notifications the Shell keeps hold of, the newest. Electron tells no click
 * on one it no longer holds, so an older one is taken off the screen and the system's list.
 */
const keptNotifications = 32;

/** Shows the notifications the Window's page asks for, or, with the Window hidden, logs them. */
export const showNotifications = (options: {
  readonly window: BrowserWindow;
  /** Whether the Window is shown, as opposed to a hidden Development Copy's. */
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
    if (window.isMinimized()) {
      window.restore();
    }
    window.show();
    app.focus({ steal: true });
    window.focus();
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
    for (const old of [...kept].slice(0, Math.max(0, kept.size - keptNotifications))) {
      letGo(old);
      old.close();
    }
    // Kept after it closes, too: a closed notification can still wait in the system's list.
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
