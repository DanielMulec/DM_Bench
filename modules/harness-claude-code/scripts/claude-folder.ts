import { Effect } from "effect";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { projectFolderName } from "../src/scrubbing.ts";
import { harnessFilesNow, removeNewHarnessFilesOf } from "./leftovers.ts";
import { claudeCodesOwnFolder, takeEach } from "./own-folders.ts";

/** The folder in which Claude Code keeps the conversations of `workingFolder`. */
export const conversationsFolderOf = (workingFolder: string): string =>
  join(claudeCodesOwnFolder("projects"), projectFolderName(realpathSync(workingFolder)));

/**
 * A new, empty folder for a journey's Claude Code to work in. As the scope closes it is removed,
 * and with it what Claude Code kept among the user's own files of the conversations held in it. What
 * is new there and tells no working folder stays, with a warning.
 */
export const throwawayWorkingFolder = (prefix = "dm-bench-live-work-") =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const before = harnessFilesNow();
      return { before, folder: mkdtempSync(join(tmpdir(), prefix)) };
    }),
    ({ before, folder }) =>
      Effect.suspend(() => {
        let unattributed: ReadonlyArray<string> = [];
        takeEach([
          () => {
            ({ unattributed } = removeNewHarnessFilesOf(before, folder));
          },
          () => rmSync(folder, { recursive: true, force: true }),
        ]);
        return Effect.forEach(
          unattributed,
          (path) => Effect.logWarning(`Not removed, as it tells no working folder: ${path}`),
          { discard: true },
        );
      }),
  ).pipe(Effect.map(({ folder }) => folder));
