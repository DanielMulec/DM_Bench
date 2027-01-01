export const channelMessages = {
  hostAddress: "dm-bench:host-address",
  pickFolder: "dm-bench:pick-folder",
  showNotification: "dm-bench:show-notification",
  /** Whether the Window is visible and in front, told at each page load and each change. */
  windowInFront: "dm-bench:window-in-front",
  /** The tag of a notification the user clicked, told once the Window is in front. */
  notificationClicked: "dm-bench:notification-clicked",
} as const;
