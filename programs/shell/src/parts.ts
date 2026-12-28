import { join } from "node:path";

/** Where the Shell finds the three other parts of DM Bench. */
export interface ShellParts {
  /** The Host program's main file, which the Shell starts on Electron's Node. */
  readonly hostProgram: string;
  readonly preload: string;
  readonly interfaceBuild: string;
}

/** The files of the built app, all in one folder: the Shell's bundle and the three parts beside it. */
export const builtAppFiles = {
  shell: "shell.mjs",
  hostProgram: "host.mjs",
  preload: "preload.cjs",
  interfaceBuild: "window",
} as const;

export const partsInSource = (shellPackage: string): ShellParts => ({
  hostProgram: join(shellPackage, "../host/src/main.ts"),
  interfaceBuild: join(shellPackage, "../window/dist"),
  preload: join(shellPackage, "dist/preload.cjs"),
});

export const partsBeside = (folder: string): ShellParts => ({
  hostProgram: join(folder, builtAppFiles.hostProgram),
  interfaceBuild: join(folder, builtAppFiles.interfaceBuild),
  preload: join(folder, builtAppFiles.preload),
});
