import { describe, expect, it } from "vite-plus/test";

import { decideStart } from "./start-decision.ts";
import type { StartSwitches } from "./start-decision.ts";

const home = "/Users/someone-in-a-test";
const named = "/tmp/a-throwaway-data-folder";

const flags = [false, true] as const;
const everySwitchCombination: ReadonlyArray<Omit<StartSwitches, "dataFolder">> = flags.flatMap(
  (visible) =>
    flags.flatMap((hidden) => flags.map((debuggingPort) => ({ visible, hidden, debuggingPort }))),
);
const nameOf = (switches: Omit<StartSwitches, "dataFolder">) =>
  Object.entries(switches)
    .filter(([, given]) => given)
    .map(([name]) => name)
    .join(", ") || "no switch";

describe("a start of a packaged Shell", () => {
  it.each(everySwitchCombination.map((switches) => [nameOf(switches), switches] as const))(
    "with %s and no Data Folder named starts on .dmbench in the handed-in home folder",
    (_name, switches) => {
      expect(
        decideStart({ packaged: true, home, switches: { ...switches, dataFolder: undefined } }),
      ).toEqual({
        _tag: "Start",
        dataFolder: `${home}/.dmbench`,
        visible: !switches.hidden,
        debuggingPort: switches.debuggingPort,
      });
    },
  );

  it.each(everySwitchCombination.map((switches) => [nameOf(switches), switches] as const))(
    "with %s starts on the Data Folder it is given",
    (_name, switches) => {
      expect(
        decideStart({ packaged: true, home, switches: { ...switches, dataFolder: named } }),
      ).toEqual({
        _tag: "Start",
        dataFolder: named,
        visible: !switches.hidden,
        debuggingPort: switches.debuggingPort,
      });
    },
  );

  it("with no Data Folder named refuses a home folder that is no absolute path", () => {
    for (const notAbsolute of ["", "relative/home"]) {
      expect(
        decideStart({
          packaged: true,
          home: notAbsolute,
          switches: { dataFolder: undefined, visible: false, hidden: false, debuggingPort: false },
        }),
      ).toMatchObject({ _tag: "Refused", reason: expect.stringContaining("home folder") });
    }
  });
});

describe("a start of a Shell from a checkout", () => {
  it.each(everySwitchCombination.map((switches) => [nameOf(switches), switches] as const))(
    "with %s starts on the Data Folder it is given, hidden unless asked, with a debugging port",
    (_name, switches) => {
      expect(
        decideStart({ packaged: false, home, switches: { ...switches, dataFolder: named } }),
      ).toEqual({
        _tag: "Start",
        dataFolder: named,
        visible: switches.visible && !switches.hidden,
        debuggingPort: true,
      });
    },
  );

  it.each(everySwitchCombination.map((switches) => [nameOf(switches), switches] as const))(
    "with %s and no Data Folder named is refused",
    (_name, switches) => {
      expect(
        decideStart({ packaged: false, home, switches: { ...switches, dataFolder: undefined } }),
      ).toEqual({
        _tag: "Refused",
        reason: "name the Data Folder with --data-folder=<absolute path>.",
      });
    },
  );
});

describe("a named Data Folder", () => {
  it.each(
    flags.flatMap((packaged) =>
      ["", "relative/data", "./data"].map((dataFolder) => [packaged, dataFolder] as const),
    ),
  )("that is no absolute path is refused, packaged %s: %j", (packaged, dataFolder) => {
    expect(
      decideStart({
        packaged,
        home,
        switches: { dataFolder, visible: false, hidden: false, debuggingPort: false },
      }),
    ).toEqual({
      _tag: "Refused",
      reason: `--data-folder names no absolute path: "${dataFolder}".`,
    });
  });
});
