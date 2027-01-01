import { Option, Schema } from "effect";
import { existsSync, readFileSync, realpathSync, rmdirSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";

import { projectFolderName } from "../src/scrubbing.ts";
import {
  claudeCodesOwnFolder,
  claudeCodesTemporaryFolder,
  isMissing,
  namesIn,
  takeEach,
} from "./own-folders.ts";

/**
 * The names in each folder where Claude Code keeps what a run leaves, by the folder's path. What is
 * kept of a conversation in the folder of its working folder is named with that folder.
 */
export const HarnessFiles = Schema.Record(Schema.String, Schema.Array(Schema.String));

export type HarnessFiles = typeof HarnessFiles.Type;

const places = () => ({
  conversations: claudeCodesOwnFolder("projects"),
  environments: claudeCodesOwnFolder("session-env"),
  taskLists: claudeCodesOwnFolder("tasks"),
  plans: claudeCodesOwnFolder("plans"),
  temporaryFiles: claudeCodesTemporaryFolder(),
});

const conversationIdIn = (name: string): string | undefined =>
  /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}(?=\.jsonl$|$)/u.exec(name)?.[0];

const harnessFilesLookingInto = (isLookedInto: (folder: string) => boolean): HarnessFiles => {
  const namesWithConversations = (place: string): ReadonlyArray<string> =>
    namesIn(place).flatMap((name) => [
      name,
      ...(isLookedInto(name) ? namesIn(join(place, name)) : [])
        .filter((inside) => conversationIdIn(inside) !== undefined)
        .map((inside) => join(name, inside)),
    ]);
  const { conversations, temporaryFiles, ...others } = places();
  const names: ReadonlyArray<readonly [string, ReadonlyArray<string>]> = [
    ...[conversations, temporaryFiles].map(
      (place) => [place, namesWithConversations(place)] as const,
    ),
    ...Object.values(others).map((place) => [place, namesIn(place)] as const),
  ];
  return Object.fromEntries(names);
};

export const harnessFilesNow = (): HarnessFiles => harnessFilesLookingInto(() => true);

const pathsSince = (before: HarnessFiles, now: HarnessFiles): ReadonlySet<string> =>
  new Set(
    Object.entries(now).flatMap(([place, names]) => {
      const known = before[place];
      if (known === undefined) {
        throw new Error(`The state says nothing of ${place}: it was taken of other folders.`);
      }
      const old = new Set(known);
      return names.filter((name) => !old.has(name)).map((name) => join(place, name));
    }),
  );

/**
 * The paths that came to Claude Code's folders since `before`, a new folder without what is in it.
 * Throws where `before` was taken of other folders, as everything would look new.
 */
export const newHarnessFiles = (before: HarnessFiles): ReadonlyArray<string> => {
  const added = pathsSince(before, harnessFilesNow());
  return [...added].filter((path) => !added.has(dirname(path)));
};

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

const readEntry = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      cwd: Schema.optionalKey(Schema.String),
      attachment: Schema.optionalKey(
        Schema.Struct({ planFilePath: Schema.optionalKey(Schema.String) }),
      ),
    }),
  ),
);

interface Conversation {
  readonly id: string;
  /** Where Claude Code was started for it; a later entry can name a folder it went to since. */
  readonly startedIn: string | undefined;
  readonly plans: ReadonlyArray<string>;
}

const readConversation = (path: string): Conversation => {
  const entries = readFileSync(path, "utf8")
    .split("\n")
    .flatMap((line) => Option.toArray(readEntry(line)));
  return {
    id: basename(path, ".jsonl"),
    startedIn: entries.find(({ cwd }) => cwd !== undefined)?.cwd,
    plans: entries.flatMap(({ attachment }) => attachment?.planFilePath ?? []),
  };
};

const readConversations = (paths: ReadonlyArray<string>) => {
  const conversations: Array<Conversation> = [];
  const problems: Array<string> = [];
  for (const path of paths) {
    try {
      conversations.push(readConversation(path));
    } catch (error) {
      if (!isMissing(error)) {
        problems.push(`${path} was not read: ${String(error)}`);
      }
    }
  }
  return { conversations, problems };
};

interface FilesOfAFolder {
  /** Of the working folder's conversations, by their ids and by the plans they name. */
  readonly files: ReadonlyArray<string>;
  /** New folders of the working folder's name that hold nothing but `files`. */
  readonly folders: ReadonlyArray<string>;
  /** New too, and maybe the working folder's: nothing in it tells, or it is a list of tasks. */
  readonly unattributed: ReadonlyArray<string>;
  readonly problems: ReadonlyArray<string>;
}

/**
 * Of the paths that came since `before`, those of `workingFolder`, which may be gone already. Two
 * working folders can share the name under which Claude Code keeps their conversations, so only a new
 * conversation whose own file names the working folder counts, with what bears its id.
 */
export const newHarnessFilesOf = (before: HarnessFiles, workingFolder: string): FilesOfAFolder => {
  const folder = checkedWorkingFolder(workingFolder);
  const { conversations, environments, plans, taskLists, temporaryFiles } = places();
  const ownName = projectFolderName(folder);
  const added = pathsSince(
    before,
    harnessFilesLookingInto((name) => name === ownName),
  );
  const kept = join(conversations, ownName);
  const temporary = join(temporaryFiles, ownName);
  const isNew = (path: string) => added.has(path) || added.has(dirname(path));
  const inside = (parent: string) =>
    namesIn(parent)
      .map((name) => join(parent, name))
      .filter(isNew);

  const { conversations: read, problems } = readConversations(
    inside(kept).filter((path) => path.endsWith(".jsonl")),
  );
  const own = read.filter(({ startedIn }) => startedIn === folder);
  const ofOthers = new Set(
    read.flatMap(({ id, startedIn }) =>
      startedIn === undefined || startedIn === folder ? [] : [id],
    ),
  );
  const newPlans = [...added].filter((path) => dirname(path) === plans);
  const files = [
    ...own.flatMap(({ id }) => [
      join(environments, id),
      join(temporaryFiles, `cache-break-state-${id}.json`),
      join(temporary, id),
      join(kept, id),
    ]),
    ...newPlans.filter((plan) => own.some((each) => each.plans.includes(plan))),
    ...own.map(({ id }) => join(kept, `${id}.jsonl`)),
  ].filter((path) => existsSync(path) && isNew(path));

  const ownPaths = new Set(files);
  const folders: Array<string> = [];
  for (const each of [temporary, join(kept, "memory"), kept]) {
    const holdsOwnAlone = namesIn(each).every((name) => ownPaths.has(join(each, name)));
    if (existsSync(each) && isNew(each) && holdsOwnAlone) {
      folders.push(each);
      ownPaths.add(each);
    }
  }
  const unattributed = [
    ...own.map(({ id }) => join(taskLists, id)).filter((path) => added.has(path)),
    ...[...newPlans, ...inside(temporary), ...inside(kept)].filter(
      (path) => !ownPaths.has(path) && !ofOthers.has(conversationIdIn(basename(path)) ?? ""),
    ),
  ];
  return { files, folders, unattributed, problems };
};

const removeFolderIfEmpty = (folder: string): boolean => {
  try {
    rmdirSync(folder);
    return true;
  } catch (error) {
    if (isMissing(error) || namesIn(folder).length > 0) {
      return false;
    }
    throw error;
  }
};

/**
 * Removes the files and folders that `newHarnessFilesOf` finds and gives their paths, and what it
 * could not attribute. A removal that fails keeps none of the others back; then it throws.
 */
export const removeNewHarnessFilesOf = (
  before: HarnessFiles,
  workingFolder: string,
): { readonly removed: ReadonlyArray<string>; readonly unattributed: ReadonlyArray<string> } => {
  const { files, folders, problems, unattributed } = newHarnessFilesOf(before, workingFolder);
  const removed: Array<string> = [];
  takeEach(
    [
      ...files.map((path) => () => {
        rmSync(path, { recursive: true, force: true });
        removed.push(path);
      }),
      ...folders.map((folder) => () => {
        if (removeFolderIfEmpty(folder)) {
          removed.push(folder);
        }
      }),
    ],
    problems,
  );
  return { removed, unattributed };
};
