import { isAbsolute, join } from "node:path";

/** The switches on the Shell's command line that a start decides on. */
export interface StartSwitches {
  /** The value of `--data-folder`; undefined when the switch is not given. */
  readonly dataFolder: string | undefined;
  readonly visible: boolean;
  readonly hidden: boolean;
  /** Whether `--remote-debugging-port` is given, the switch Chromium opens its port on. */
  readonly debuggingPort: boolean;
}

export type StartDecision =
  | { readonly _tag: "Refused"; readonly reason: string }
  | {
      readonly _tag: "Start";
      readonly dataFolder: string;
      readonly visible: boolean;
      /** Whether the Shell opens a debugging port and writes it into the Data Folder. */
      readonly debuggingPort: boolean;
    };

const installedDataFolder = ".dmbench";

/**
 * What a start of the Shell does: a packaged Shell starts on `~/.dmbench` with its Window shown
 * and no debugging port unless its switches say otherwise; a Shell from a checkout has to be
 * given its Data Folder, stays hidden unless asked and always opens a debugging port.
 */
export const decideStart = (given: {
  readonly packaged: boolean;
  readonly home: string;
  readonly switches: StartSwitches;
}): StartDecision => {
  const { home, packaged, switches } = given;
  const named = switches.dataFolder;
  if (named !== undefined && !isAbsolute(named)) {
    return {
      _tag: "Refused",
      reason: `--data-folder names no absolute path: "${named}".`,
    };
  }
  if (named === undefined && !packaged) {
    return {
      _tag: "Refused",
      reason: "name the Data Folder with --data-folder=<absolute path>.",
    };
  }
  if (named === undefined && !isAbsolute(home)) {
    return {
      _tag: "Refused",
      reason: `the home folder is no absolute path: "${home}"; name the Data Folder with --data-folder=<absolute path>.`,
    };
  }
  return {
    _tag: "Start",
    dataFolder: named ?? join(home, installedDataFolder),
    visible: !switches.hidden && (packaged || switches.visible),
    debuggingPort: !packaged || switches.debuggingPort,
  };
};
