import { describe, expect, it } from "vite-plus/test";

import { decideStart } from "./start-decision.ts";
import type { StartSwitches } from "./start-decision.ts";

const home = "/Users/someone-in-a-test";
const named = "/tmp/a-throwaway-data-folder";

type WindowAndPortSwitches = Omit<StartSwitches, "dataFolder">;

const flags = [false, true] as const;
const portsAsked = [undefined, "0", "9222"] as const;
const everySwitchCombination: ReadonlyArray<readonly [string, WindowAndPortSwitches]> =
  flags.flatMap((visible) =>
    flags.flatMap((hidden) =>
      portsAsked.map((debuggingPort) => {
        const switches = { visible, hidden, debuggingPort };
        const name =
          [
            visible ? "--visible" : "",
            hidden ? "--hidden" : "",
            debuggingPort === undefined ? "" : `--remote-debugging-port=${debuggingPort}`,
          ]
            .filter((given) => given !== "")
            .join(" ") || "no switch";
        return [name, switches] as const;
      }),
    ),
  );

const askedPort = (switches: WindowAndPortSwitches) =>
  switches.debuggingPort === undefined ? undefined : Number(switches.debuggingPort);

describe("a start of a packaged Shell", () => {
  it.each(everySwitchCombination)(
    "with %s and no Data Folder named starts on .dmbench in the handed-in home folder",
    (_name, switches) => {
      expect(
        decideStart({ packaged: true, home, switches: { ...switches, dataFolder: undefined } }),
      ).toEqual({
        _tag: "Start",
        dataFolder: `${home}/.dmbench`,
        visible: !switches.hidden,
        debuggingPort: askedPort(switches) ?? null,
      });
    },
  );

  it.each(everySwitchCombination)(
    "with %s starts on the Data Folder it is given",
    (_name, switches) => {
      expect(
        decideStart({ packaged: true, home, switches: { ...switches, dataFolder: named } }),
      ).toEqual({
        _tag: "Start",
        dataFolder: named,
        visible: !switches.hidden,
        debuggingPort: askedPort(switches) ?? null,
      });
    },
  );

  it("with no Data Folder named refuses a home folder that is no absolute path", () => {
    for (const notAbsolute of ["", "relative/home"]) {
      expect(
        decideStart({
          packaged: true,
          home: notAbsolute,
          switches: {
            dataFolder: undefined,
            visible: false,
            hidden: false,
            debuggingPort: undefined,
          },
        }),
      ).toEqual({
        _tag: "Refused",
        reason: expect.stringContaining("home folder"),
        visible: true,
      });
    }
  });
});

describe("a start of a Shell from a checkout", () => {
  it.each(everySwitchCombination)(
    "with %s starts on the Data Folder it is given, hidden unless asked, with a debugging port",
    (_name, switches) => {
      expect(
        decideStart({ packaged: false, home, switches: { ...switches, dataFolder: named } }),
      ).toEqual({
        _tag: "Start",
        dataFolder: named,
        visible: switches.visible && !switches.hidden,
        debuggingPort: askedPort(switches) ?? 0,
      });
    },
  );

  it.each(everySwitchCombination)(
    "with %s and no Data Folder named is refused",
    (_name, switches) => {
      expect(
        decideStart({ packaged: false, home, switches: { ...switches, dataFolder: undefined } }),
      ).toEqual({
        _tag: "Refused",
        reason: "name the Data Folder with --data-folder=<absolute path>.",
        visible: switches.visible && !switches.hidden,
      });
    },
  );
});

describe("a switch's value", () => {
  it.each(
    flags.flatMap((packaged) =>
      ["", "relative/data", "./data"].map((dataFolder) => [packaged, dataFolder] as const),
    ),
  )(
    "of --data-folder that is no absolute path is refused, packaged %s: %j",
    (packaged, dataFolder) => {
      expect(
        decideStart({
          packaged,
          home,
          switches: { dataFolder, visible: false, hidden: false, debuggingPort: undefined },
        }),
      ).toEqual({
        _tag: "Refused",
        reason: `--data-folder names no absolute path: "${dataFolder}".`,
        visible: packaged,
      });
    },
  );

  it.each(
    flags.flatMap((packaged) =>
      ["", "abc", "-1", "65536", "123456", "80.5"].map((port) => [packaged, port] as const),
    ),
  )("of --remote-debugging-port that is no port is refused, packaged %s: %j", (packaged, port) => {
    expect(
      decideStart({
        packaged,
        home,
        switches: { dataFolder: named, visible: false, hidden: false, debuggingPort: port },
      }),
    ).toEqual({
      _tag: "Refused",
      reason: `--remote-debugging-port names no port from 0 to 65535: "${port}".`,
      visible: packaged,
    });
  });
});
