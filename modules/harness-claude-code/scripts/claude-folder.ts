import { Effect } from "effect";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import { projectFolderName } from "../src/scrubbing.ts";

/** A folder of Claude Code's own, such as `plans`, where the user's Claude Code keeps it. */
export const claudeCodesOwnFolder = (name: string): string =>
  join(process.env["CLAUDE_CONFIG_DIR"] ?? join(homedir(), ".claude"), name);

/** The folder in which Claude Code keeps the conversations of `workingFolder`. */
export const conversationsFolderOf = (workingFolder: string): string =>
  join(claudeCodesOwnFolder("projects"), projectFolderName(realpathSync(workingFolder)));

/**
 * A new, empty folder for a journey's Claude Code to work in. As the scope closes it is removed,
 * and with it the conversations Claude Code kept of it among the user's own.
 */
export const throwawayWorkingFolder = (prefix = "dm-bench-live-work-") =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const folder = mkdtempSync(join(tmpdir(), prefix));
      return { folder, conversations: conversationsFolderOf(folder) };
    }),
    ({ conversations, folder }) =>
      Effect.sync(() => {
        for (const made of [conversations, folder]) {
          rmSync(made, { recursive: true, force: true });
        }
      }),
  ).pipe(Effect.map(({ folder }) => folder));
