export const startFailureTitle = "DM Bench could not start";

export interface StartFailure {
  readonly reason: string;
  /** The last lines the Host printed, when it ended before it gave out its address. */
  readonly lastWords: string | undefined;
  readonly version: string;
  /** The log file, when one is kept. */
  readonly log: string | undefined;
}

export const startFailureText = (failure: StartFailure): string =>
  [
    failure.reason,
    ...(failure.lastWords === undefined || failure.lastWords === ""
      ? []
      : ["", "What the Host said last:", failure.lastWords]),
    "",
    `DM Bench ${failure.version}`,
    ...(failure.log === undefined ? [] : [`The log: ${failure.log}`]),
  ].join("\n");
