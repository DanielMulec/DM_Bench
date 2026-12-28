import { app } from "electron";
import type { BrowserWindow } from "electron";

/** Shows the Window and brings it to the front, also from behind another app. */
export const bringToFront = (window: BrowserWindow): void => {
  if (window.isMinimized()) {
    window.restore();
  }
  window.show();
  app.focus({ steal: true });
  window.focus();
};
