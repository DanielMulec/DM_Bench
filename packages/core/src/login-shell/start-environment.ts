import { delimiter } from "node:path";

import type { EnvironmentNames, StartEnvironment } from "../harness-contract.ts";
import type { Answer } from "./shell-run.ts";

// Electron runs as plain Node under it (https://www.electronjs.org/docs/latest/api/environment-variables#electron_run_as_node),
// so an Electron app a Harness starts would too.
export const runsElectronAsNode = "ELECTRON_RUN_AS_NODE";

export const segmentsOf = (path: string | undefined): ReadonlyArray<string> =>
  path === undefined || path === "" ? [] : path.split(delimiter);

export const mergedPath = (shells: string | undefined, hosts: string | undefined): string =>
  [...new Set([...segmentsOf(shells), ...segmentsOf(hosts)])].join(delimiter);

export const startEnvironmentOf = (
  hosts: NodeJS.ProcessEnv,
  answer: Answer | undefined,
  { leftOut, neverFromTheShell }: EnvironmentNames,
): StartEnvironment => {
  const environment = new Map<string, string>();
  for (const [name, value] of Object.entries(hosts)) {
    if (value !== undefined) {
      environment.set(name, value);
    }
  }
  if (answer !== undefined) {
    for (const [name, value] of answer) {
      if (!neverFromTheShell.includes(name)) {
        environment.set(name, value);
      }
    }
    environment.set("PATH", mergedPath(answer.get("PATH"), hosts["PATH"]));
  }
  for (const name of [runsElectronAsNode, ...leftOut]) {
    environment.delete(name);
  }
  return Object.fromEntries(environment);
};
