import { isAbsolute, join } from "node:path";

export interface StartSwitches {
  /** The value of `--data-folder`; undefined when the switch is not given. */
  readonly dataFolder: string | undefined;
  readonly visible: boolean;
  readonly hidden: boolean;
  /** The value of `--remote-debugging-port`, Chromium's own switch; undefined when not given. */
  readonly debuggingPort: string | undefined;
}

export type StartDecision =
  | {
      readonly _tag: "Refused";
      readonly reason: string;
      /** Whether the Window would have shown, so that the refusal shows in a box. */
      readonly visible: boolean;
    }
  | {
      readonly _tag: "Start";
      readonly dataFolder: string;
      readonly visible: boolean;
      /** The port Chromium is to open, 0 for one of its choosing; null for none. */
      readonly debuggingPort: number | null;
    };

/** The Installed Copy's Data Folder, in the home folder `home`. */
export const installedDataFolderIn = (home: string): string => join(home, ".dmbench");

const portValue = /^\d{1,5}$/u;

export const decideStart = (given: {
  readonly packaged: boolean;
  readonly home: string;
  readonly switches: StartSwitches;
}): StartDecision => {
  const { home, packaged, switches } = given;
  const visible = !switches.hidden && (packaged || switches.visible);
  const refused = (reason: string): StartDecision => ({ _tag: "Refused", reason, visible });
  const named = switches.dataFolder;
  if (named !== undefined && !isAbsolute(named)) {
    return refused(`--data-folder names no absolute path: "${named}".`);
  }
  if (named === undefined && !packaged) {
    return refused("name the Data Folder with --data-folder=<absolute path>.");
  }
  if (named === undefined && !isAbsolute(home)) {
    return refused(
      `the home folder is no absolute path: "${home}"; name the Data Folder with --data-folder=<absolute path>.`,
    );
  }
  const askedPort = switches.debuggingPort;
  if (askedPort !== undefined && (!portValue.test(askedPort) || Number(askedPort) > 65_535)) {
    return refused(`--remote-debugging-port names no port from 0 to 65535: "${askedPort}".`);
  }
  const defaultPort = packaged ? null : 0;
  return {
    _tag: "Start",
    dataFolder: named ?? installedDataFolderIn(home),
    visible,
    debuggingPort: askedPort === undefined ? defaultPort : Number(askedPort),
  };
};
