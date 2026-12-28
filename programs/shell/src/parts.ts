import { join } from "node:path";

/** Where the Shell finds the three other parts of DM Bench. */
export interface ShellParts {
  /** The Host program's main file, which the Shell starts on Electron's Node. */
  readonly hostProgram: string;
  readonly preload: string;
  /** The folder of the Window's build. */
  readonly interfaceBuild: string;
}

/** The files of the built app, all in one folder: the Shell's bundle and the three parts beside it. */
export const builtAppFiles = {
  shell: "shell.mjs",
  hostProgram: "host.mjs",
  preload: "preload.cjs",
  interfaceBuild: "window",
} as const;

/** The parts in their source places, around the Shell's package in a checkout. */
export const partsInSource = (shellPackage: string): ShellParts => ({
  hostProgram: join(shellPackage, "../host/src/main.ts"),
  interfaceBuild: join(shellPackage, "../window/dist"),
  preload: join(shellPackage, "dist/preload.cjs"),
});

/** The parts beside the Shell's bundle, in the built app's folder. */
export const partsBeside = (folder: string): ShellParts => ({
  hostProgram: join(folder, builtAppFiles.hostProgram),
  interfaceBuild: join(folder, builtAppFiles.interfaceBuild),
  preload: join(folder, builtAppFiles.preload),
});
