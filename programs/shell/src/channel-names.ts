/**
 * The names of the messages that travel between the Window's page and the Shell. The preload
 * sends the first three for the channel it offers, and the Shell answers them; the Shell
 * sends the last one by itself.
 */
export const channelMessages = {
  hostAddress: "dm-bench:host-address",
  pickFolder: "dm-bench:pick-folder",
  /** The page follows whether the Window is in front; the Shell tells it at once. */
  followWindowInFront: "dm-bench:follow-window-in-front",
  /** Whether the Window is visible and in front, told at a follow and at every change. */
  windowInFront: "dm-bench:window-in-front",
} as const;
