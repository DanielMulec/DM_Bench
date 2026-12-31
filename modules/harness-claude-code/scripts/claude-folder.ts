import { Effect } from "effect";
import { existsSync, mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join } from "node:path";

import { hostFolders } from "../src/project-trust.ts";
import { projectFolderName } from "../src/scrubbing.ts";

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

export const namesIn = (folder: string): ReadonlyArray<string> =>
  existsSync(folder) ? readdirSync(folder) : [];

const conversationId = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}(?=\.jsonl$|$)/u;

/** The ids of the conversations that left something in the folders. */
export const conversationIdsIn = (folders: ReadonlyArray<string>): ReadonlySet<string> =>
  new Set(folders.flatMap(namesIn).flatMap((name) => conversationId.exec(name)?.[0] ?? []));

const conversationsIn = (projects: string, workingFolder: string): string =>
  join(projects, projectFolderName(realpathSync(workingFolder)));

/** The folder in which Claude Code keeps the conversations of `workingFolder`. */
export const conversationsFolderOf = (workingFolder: string): string =>
  conversationsIn(claudeCodesOwnFolder("projects"), workingFolder);

/**
 * A new, empty folder for a journey's Claude Code to work in. As the scope closes it is removed,
 * and with it what Claude Code kept among the user's own: its conversations, what it kept of each
 * one's environment, and its temporary files.
 */
export const throwawayWorkingFolder = (prefix = "dm-bench-live-work-") =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const projects = claudeCodesOwnFolder("projects");
      const environments = claudeCodesOwnFolder("session-env");
      const temporary = claudeCodesTemporaryFolder();
      const folder = mkdtempSync(join(tmpdir(), prefix));
      const conversations = conversationsIn(projects, folder);
      return {
        folder,
        conversations,
        environments,
        temporaryFiles: join(temporary, basename(conversations)),
      };
    }),
    ({ conversations, environments, folder, temporaryFiles }) =>
      Effect.sync(() => {
        const ids = conversationIdsIn([conversations, temporaryFiles]);
        const environmentsKept = [...ids].map((id) => join(environments, id));
        for (const made of [...environmentsKept, temporaryFiles, conversations, folder]) {
          rmSync(made, { recursive: true, force: true });
        }
      }),
  ).pipe(Effect.map(({ folder }) => folder));
