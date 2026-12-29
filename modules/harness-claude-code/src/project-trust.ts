import type { TrustNotRecorded } from "@dm-bench/core/host";
import { Effect, Option, Semaphore } from "effect";
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";

import { recordKeys, targetOf } from "./claude-json.ts";
import { gitRootOf, isInside, realPathOf } from "./git-root.ts";

/** Where the Harness Adapter finds the folder Claude Code keeps its file in. */
export interface ClaudeCodeFolders {
  readonly home: () => string;
  /** The folder `CLAUDE_CONFIG_DIR` names, which takes the place of the home folder. */
  readonly configDir: () => string | undefined;
}

export const hostFolders: ClaudeCodeFolders = {
  home: homedir,
  configDir: () => process.env["CLAUDE_CONFIG_DIR"],
};

/** The folder `configDir` names, resolved against the Working Folder; undefined where it names none. */
export const configFolderOf = (
  configDir: string | undefined,
  workingFolder: string,
): string | undefined =>
  configDir === undefined || configDir === "" ? undefined : resolve(workingFolder, configDir);

// Claude Code looks up the NFC form of the path, normalized, as Orca writes it (#79,
// `references/orca/src/main/claude/configuration/claude-folder-trust-file.ts:33-37`).
const keyOf = (path: string): string => resolve(path.normalize("NFC"));

const formsOf = (path: string) =>
  Effect.map(realPathOf(path), (real) =>
    Option.match(real, { onNone: () => [keyOf(path)], onSome: (to) => [keyOf(path), keyOf(to)] }),
  );

// A Harness may extend a folder's trust to the folders inside it, as Orca's guard says (#79,
// `references/orca/src/shared/agent-launch/permissions/workspace-pretrust-scope.ts:6`).
const tooBroad = (forms: ReadonlyArray<string>, homes: ReadonlyArray<string>): boolean =>
  forms.some((form) => form === sep || homes.some((home) => isInside(form, home)));

const isFolder = (path: string) =>
  Effect.tryPromise({ try: () => stat(path), catch: () => undefined }).pipe(
    Effect.map((entry) => entry.isDirectory()),
    Effect.orElseSucceed(() => false),
  );

const keysFor = (workingFolder: string, home: string) =>
  Effect.gen(function* () {
    const homes = yield* formsOf(home);
    const own = yield* formsOf(workingFolder);
    if (tooBroad(own, homes)) {
      return [];
    }
    const root = yield* gitRootOf(workingFolder);
    const rootForms = Option.isSome(root) ? [keyOf(root.value)] : [];
    return [...new Set([...own, ...(tooBroad(rootForms, homes) ? [] : rootForms)])];
  });

/**
 * Records a Working Folder as trusted in Claude Code's `.claude.json`: the folder as named, with
 * its links resolved, and its Git root, none of them `/`, the home folder or a folder above it.
 */
export const trustRecorder = (folders: ClaudeCodeFolders) => {
  const inOrder = new Map<string, Semaphore.Semaphore>();
  const writesTo = (target: string) => {
    const known = inOrder.get(target);
    if (known !== undefined) {
      return known;
    }
    const made = Semaphore.makeUnsafe(1);
    inOrder.set(target, made);
    return made;
  };
  return (workingFolder: string): Effect.Effect<void, TrustNotRecorded> =>
    Effect.gen(function* () {
      const home = folders.home();
      const file = join(configFolderOf(folders.configDir(), workingFolder) ?? home, ".claude.json");
      const target = yield* targetOf(file);
      if (!(yield* isFolder(workingFolder))) {
        return yield* Effect.fail<TrustNotRecorded>({
          _tag: "TrustNotRecorded",
          message: `There is no folder ${workingFolder}.`,
        });
      }
      const keys = yield* keysFor(workingFolder, home);
      if (keys.length > 0) {
        yield* recordKeys(file, target, keys, writesTo(target));
      }
    });
};
