import { text } from "@dm-bench/core/texts";

/**
 * A span of time as the interface says it, in whole seconds, minutes and hours.
 */
export const duration = (millis: number): string => {
  const seconds = Math.max(0, Math.round(millis / 1000));
  if (seconds < 60) {
    return text("duration.seconds", { seconds: String(seconds) });
  }
  const minutes = Math.floor(seconds / 60);
  return minutes < 60
    ? text("duration.minutes", { minutes: String(minutes), seconds: String(seconds % 60) })
    : text("duration.hours", {
        hours: String(Math.floor(minutes / 60)),
        minutes: String(minutes % 60),
      });
};
