/**
 * The names of the two messages that travel between the Window's page and the Shell. The
 * preload sends them for the channel it offers, and the Shell answers them.
 */
export const channelMessages = {
  hostAddress: "dm-bench:host-address",
  pickFolder: "dm-bench:pick-folder",
} as const;
