import { useSyncExternalStore } from "react";

// Variant A draws the diff panel as a column of the main area from this width on, and as a
// sheet below it (#10).
const wide = "(min-width: 1100px)";

const follow = (changed: () => void) => {
  const query = globalThis.matchMedia(wide);
  query.addEventListener("change", changed);
  return () => query.removeEventListener("change", changed);
};

const isWide = () => globalThis.matchMedia(wide).matches;

/** Whether the Window is wide enough for the diff panel beside the Session's column. */
export const useWideWindow = (): boolean => useSyncExternalStore(follow, isWide);
