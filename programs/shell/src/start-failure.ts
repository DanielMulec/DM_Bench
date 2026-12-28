export const startFailureTitle = "DM Bench could not start";

/** The text of the error box a visible Shell shows for a start that failed, before it quits. */
export const startFailureText = (failure: {
  readonly reason: string;
  /** The last lines the Host printed, when it ended before it gave out its address. */
  readonly lastWords: string | undefined;
  readonly version: string;
  /** The log file, when one is kept. */
  readonly log: string | undefined;
}): string =>
  [
    failure.reason,
    ...(failure.lastWords === undefined || failure.lastWords === ""
      ? []
      : ["", "What the Host said last:", failure.lastWords]),
    "",
    `DM Bench ${failure.version}`,
    ...(failure.log === undefined ? [] : [`The log: ${failure.log}`]),
  ].join("\n");
