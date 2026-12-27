/**
 * The names of the messages that travel between the Window's page and the Shell. The preload
 * sends the first two for the channel it offers, and the Shell answers them; the Shell sends
 * the third by itself.
 */
export const channelMessages = {
  hostAddress: "dm-bench:host-address",
  pickFolder: "dm-bench:pick-folder",
  /** Whether the Window is visible and in front, told at each load of the page and at every change. */
  windowInFront: "dm-bench:window-in-front",
} as const;
