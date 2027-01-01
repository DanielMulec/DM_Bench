import { readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";

import { hostFolders } from "../src/project-trust.ts";

/**
 * A folder of Claude Code's own, such as `plans`, where the user's Claude Code keeps it. Throws
 * where `CLAUDE_CONFIG_DIR` is relative.
 */
export const claudeCodesOwnFolder = (name: string): string => {
  const configDir = hostFolders.configDir();
  if (configDir === undefined || configDir === "") {
    return join(hostFolders.home(), ".claude", name);
  }
  if (!isAbsolute(configDir)) {
    throw new TypeError(`CLAUDE_CONFIG_DIR names no absolute path: "${configDir}".`);
  }
  return join(configDir, name);
};

/**
 * The folder of Claude Code's temporary files, which holds one folder for each working folder:
 * https://code.claude.com/docs/en/env-vars (`CLAUDE_CODE_TMPDIR`)
 */
export const claudeCodesTemporaryFolder = (): string => {
  const named = process.env["CLAUDE_CODE_TMPDIR"] ?? "";
  const byDefault = process.platform === "darwin" ? "/tmp" : tmpdir();
  return join(named === "" ? byDefault : named, `claude-${process.getuid?.() ?? ""}`);
};

export const isMissing = (error: unknown): boolean =>
  error instanceof Error &&
  "code" in error &&
  (error.code === "ENOENT" || error.code === "ENOTDIR");

/** The names in a folder, none where it is missing or no folder. */
export const namesIn = (folder: string): ReadonlyArray<string> => {
  try {
    return readdirSync(folder);
  } catch (error) {
    if (isMissing(error)) {
      return [];
    }
    throw error;
  }
};

/** Takes every step, also after one that failed, and then throws with the reason of each that did. */
export const takeEach = (
  steps: Iterable<() => void>,
  problems: ReadonlyArray<string> = [],
): void => {
  const failed = [...problems];
  for (const step of steps) {
    try {
      step();
    } catch (error) {
      failed.push(error instanceof Error ? error.message : String(error));
    }
  }
  if (failed.length > 0) {
    throw new Error(failed.join("\n"));
  }
};
