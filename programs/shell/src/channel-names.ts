/**
 * The names of the messages that travel between the Window's page and the Shell. The preload
 * sends the host address, the folder picker and a notification to show for the channel it
 * offers, and the Shell answers them; the Shell sends the other two by itself.
 */
export const channelMessages = {
  hostAddress: "dm-bench:host-address",
  pickFolder: "dm-bench:pick-folder",
  showNotification: "dm-bench:show-notification",
  /** Whether the Window is visible and in front, told at each load of the page and at every change. */
  windowInFront: "dm-bench:window-in-front",
  /** The tag of a notification the user clicked, told once the Window is in front. */
  notificationClicked: "dm-bench:notification-clicked",
} as const;
