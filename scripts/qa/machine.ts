import {
  HarnessFiles,
  harnessFilesNow,
  newHarnessFiles,
} from "@dm-bench/host-program/test-modules";
import { harnessNames } from "@dm-bench/lint-rules/harness-names";
import { Schema } from "effect";
import { existsSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { identityOf, readProcesses } from "../launch-test/processes.ts";
import type { SeenProcess } from "../launch-test/processes.ts";

const MachineState = Schema.Struct({
  harnessFiles: HarnessFiles,
  processes: Schema.Array(Schema.String),
  temporary: Schema.Record(Schema.String, Schema.Array(Schema.String)),
});

export type MachineState = typeof MachineState.Type;

export const readMachineState = Schema.decodeUnknownSync(Schema.fromJsonString(MachineState));

const harnessItself = new RegExp(String.raw`^(?:\S*/)?(?:${harnessNames.join("|")})(?:\s|$)`, "u");
const ownParts = /\/(?:Electron|DM Bench[^/]*)\.app\/|\/programs\/host\/src\/main\.ts/u;

export const isOfARun = ({ command }: Pick<SeenProcess, "command">): boolean =>
  harnessItself.test(command) || ownParts.test(command);

const soloLock = "dm-bench-check.lock";

export const isTemporaryOfARun = (name: string): boolean =>
  /^dm-?bench-/u.test(name) && !name.startsWith(soloLock);

const temporaryNow = (folders: ReadonlyArray<string>): MachineState["temporary"] =>
  Object.fromEntries(
    folders.map((folder) => [
      folder,
      existsSync(folder) ? readdirSync(folder).filter(isTemporaryOfARun) : [],
    ]),
  );

const processesNow = async () => (await readProcesses()).filter(isOfARun);

export const machineStateNow = async (): Promise<MachineState> => ({
  harnessFiles: harnessFilesNow(),
  processes: (await processesNow()).map(identityOf),
  temporary: temporaryNow([...new Set([tmpdir(), "/tmp"])]),
});

export const leftSince = async (before: MachineState): Promise<ReadonlyArray<string>> => {
  const known = new Set(before.processes);
  const processes = (await processesNow()).filter((each) => !known.has(identityOf(each)));
  const temporary = Object.entries(temporaryNow(Object.keys(before.temporary))).flatMap(
    ([folder, names]) => {
      const old = new Set(before.temporary[folder]);
      return names.filter((name) => !old.has(name)).map((name) => join(folder, name));
    },
  );
  return [
    ...processes.map(({ command, pid }) => `process ${pid}: ${command}`),
    ...temporary.map((path) => `temporary: ${path}`),
    ...newHarnessFiles(before.harnessFiles).map((path) => `the Harness's: ${path}`),
  ];
};
