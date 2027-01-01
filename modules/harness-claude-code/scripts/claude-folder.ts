import { Effect } from "effect";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { projectFolderName } from "../src/scrubbing.ts";
import { harnessFilesNow, removeNewHarnessFilesOf } from "./leftovers.ts";
import { claudeCodesOwnFolder, takeEach } from "./own-folders.ts";

export const conversationsFolderOf = (workingFolder: string): string =>
  join(claudeCodesOwnFolder("projects"), projectFolderName(realpathSync(workingFolder)));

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
