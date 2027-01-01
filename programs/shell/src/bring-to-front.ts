import { app } from "electron";
import type { BrowserWindow } from "electron";

export const bringToFront = (window: BrowserWindow): void => {
  if (window.isMinimized()) {
    window.restore();
  }
  window.show();
  app.focus({ steal: true });
  window.focus();
};
