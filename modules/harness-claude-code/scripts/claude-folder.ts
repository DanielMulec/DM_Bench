import { Effect } from "effect";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";

import { hostFolders } from "../src/project-trust.ts";
import { projectFolderName } from "../src/scrubbing.ts";

/**
 * A folder of Claude Code's own, such as `plans`, where the user's Claude Code keeps it. Throws
 * where `CLAUDE_CONFIG_DIR` is relative: Claude Code then keeps one in each folder it works in.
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

const conversationsIn = (projects: string, workingFolder: string): string =>
  join(projects, projectFolderName(realpathSync(workingFolder)));

/** The folder in which Claude Code keeps the conversations of `workingFolder`. */
export const conversationsFolderOf = (workingFolder: string): string =>
  conversationsIn(claudeCodesOwnFolder("projects"), workingFolder);

/**
 * A new, empty folder for a journey's Claude Code to work in. As the scope closes it is removed,
 * and with it the conversations Claude Code kept of it among the user's own.
 */
export const throwawayWorkingFolder = (prefix = "dm-bench-live-work-") =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const projects = claudeCodesOwnFolder("projects");
      const folder = mkdtempSync(join(tmpdir(), prefix));
      return { folder, conversations: conversationsIn(projects, folder) };
    }),
    ({ conversations, folder }) =>
      Effect.sync(() => {
        for (const made of [conversations, folder]) {
          rmSync(made, { recursive: true, force: true });
        }
      }),
  ).pipe(Effect.map(({ folder }) => folder));
