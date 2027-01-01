import { readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";

import { hostFolders } from "../src/project-trust.ts";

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

// Claude Code keeps its temporary files in one folder for each working folder
// (`CLAUDE_CODE_TMPDIR`):
// https://code.claude.com/docs/en/env-vars
export const claudeCodesTemporaryFolder = (): string => {
  const named = process.env["CLAUDE_CODE_TMPDIR"] ?? "";
  const byDefault = process.platform === "darwin" ? "/tmp" : tmpdir();
  return join(named === "" ? byDefault : named, `claude-${process.getuid?.() ?? ""}`);
};

export const isMissing = (error: unknown): boolean =>
  error instanceof Error &&
  "code" in error &&
  (error.code === "ENOENT" || error.code === "ENOTDIR");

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
