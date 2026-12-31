import { Schema } from "effect";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";

import { projectFolderName } from "../src/scrubbing.ts";
import {
  claudeCodesOwnFolder,
  claudeCodesTemporaryFolder,
  conversationIdsIn,
  namesIn,
} from "./claude-folder.ts";

/** The names in each folder where Claude Code keeps what a run leaves, by the folder's path. */
export const HarnessFiles = Schema.Record(Schema.String, Schema.Array(Schema.String));

export type HarnessFiles = typeof HarnessFiles.Type;

const places = () => ({
  conversations: claudeCodesOwnFolder("projects"),
  environments: claudeCodesOwnFolder("session-env"),
  taskLists: claudeCodesOwnFolder("tasks"),
  plans: claudeCodesOwnFolder("plans"),
  temporaryFiles: claudeCodesTemporaryFolder(),
});

export const harnessFilesNow = (): HarnessFiles =>
  Object.fromEntries(Object.values(places()).map((place) => [place, namesIn(place)]));

/**
 * The paths that came to Claude Code's folders since `before`. Throws where `before` was taken of
 * other folders, as everything would look new.
 */
export const newHarnessFiles = (before: HarnessFiles): ReadonlyArray<string> =>
  Object.entries(harnessFilesNow()).flatMap(([place, names]) => {
    const known = before[place];
    if (known === undefined) {
      throw new Error(`The state says nothing of ${place}: it was taken of other folders.`);
    }
    const old = new Set(known);
    return names.filter((name) => !old.has(name)).map((name) => join(place, name));
  });

const realPathOf = (path: string): string =>
  existsSync(path) ? realpathSync(path) : join(realPathOf(dirname(path)), basename(path));

const isAtOrAbove = (folder: string, other: string): boolean => {
  const below = relative(folder, other);
  return below === "" || (!below.startsWith("..") && !isAbsolute(below));
};

const checkedWorkingFolder = (named: string): string => {
  if (!isAbsolute(named)) {
    throw new Error(`The working folder is no absolute path: "${named}".`);
  }
  const folder = realPathOf(resolve(named));
  if (isAtOrAbove(folder, realpathSync(homedir()))) {
    throw new Error(`The working folder is the home folder or above it: "${named}".`);
  }
  return folder;
};

const plansNamedIn = (conversations: string, plans: ReadonlyArray<string>) => {
  const texts = namesIn(conversations)
    .filter((name) => name.endsWith(".jsonl"))
    .map((name) => readFileSync(join(conversations, name), "utf8"));
  return plans.filter((plan) => texts.some((text) => text.includes(`/plans/${basename(plan)}`)));
};

/**
 * Of the paths that came since `before`, those Claude Code made for `workingFolder`, which may be
 * gone already: its conversations and temporary files, what is named by one of its conversations'
 * ids, and the plans its conversations name. The conversations come last, as they tell the others.
 */
export const newHarnessFilesOf = (
  before: HarnessFiles,
  workingFolder: string,
): ReadonlyArray<string> => {
  const own = projectFolderName(checkedWorkingFolder(workingFolder));
  const { conversations, environments, plans, taskLists, temporaryFiles } = places();
  const ownConversations = join(conversations, own);
  const ownTemporaryFiles = join(temporaryFiles, own);
  const added = newHarnessFiles(before);
  const ids = [...conversationIdsIn([ownConversations, ownTemporaryFiles])];
  const isOfAnId = (path: string) =>
    [environments, taskLists, temporaryFiles].includes(dirname(path)) &&
    ids.some((id) => basename(path).includes(id));
  return [
    ...added.filter(isOfAnId),
    ...plansNamedIn(
      ownConversations,
      added.filter((path) => dirname(path) === plans),
    ),
    ...added.filter((path) => path === ownTemporaryFiles),
    ...added.filter((path) => path === ownConversations),
  ];
};
