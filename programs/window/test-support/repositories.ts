/**
 * The Git repositories that the Window's journeys run their Turns in: each in a throwaway
 * folder that this file made, with the real `git`. The browser tests make, change and read them
 * through Vitest's browser commands, which run here, in Node.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";

// The journeys' own `git` names no repository of the program that runs them, as a hook that
// runs them would, and reads neither the user's nor the system's settings.
const gitEnvironment = {
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_"))),
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Someone",
  GIT_AUTHOR_EMAIL: "someone@example.com",
  GIT_COMMITTER_NAME: "Someone",
  GIT_COMMITTER_EMAIL: "someone@example.com",
};

const gitIn = (folder: string, ...args: ReadonlyArray<string>): string =>
  execFileSync("git", args, {
    cwd: folder,
    env: gitEnvironment,
    encoding: "utf8",
    timeout: 30_000,
  });

// The repositories this file made; no other folder is changed or removed.
const made = new Set<string>();

/** What a journey does to a repository's files: writes each text, writes binary files, removes. */
export interface FileChanges {
  readonly write?: Readonly<Record<string, string>>;
  /** Files written with bytes that make Git take them as binary. */
  readonly binary?: ReadonlyArray<string>;
  /** Text files written in Latin-1, which is not UTF-8. */
  readonly latin1?: ReadonlyArray<string>;
  readonly remove?: ReadonlyArray<string>;
}

// A path a journey names is refused unless it stays inside the repository.
const inside = (folder: string, path: string): string => {
  const whole = resolve(folder, path);
  const gitFolder = join(folder, ".git");
  if (
    !whole.startsWith(`${folder}${sep}`) ||
    whole === gitFolder ||
    whole.startsWith(`${gitFolder}${sep}`)
  ) {
    throw new Error(`${path} is no path inside the repository's work tree.`);
  }
  return whole;
};

const apply = (folder: string, changes: FileChanges) => {
  const paths = [
    ...Object.keys(changes.write ?? {}),
    ...(changes.binary ?? []),
    ...(changes.latin1 ?? []),
    ...(changes.remove ?? []),
  ];
  for (const path of paths) {
    inside(folder, path);
  }
  for (const [path, content] of Object.entries(changes.write ?? {})) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), content);
  }
  for (const path of changes.binary ?? []) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), Uint8Array.from([0, 1, 2, 0, 255, 254, 0, 9]));
  }
  for (const path of changes.latin1 ?? []) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), Uint8Array.from([0x63, 0x61, 0x66, 0xe9, 0x0a]));
  }
  for (const path of changes.remove ?? []) {
    rmSync(join(folder, path));
  }
};

/**
 * A repository in a new throwaway folder, with the files written in its one commit; in a
 * folder of that name inside it when `name` is given, so that its Project has that name.
 */
const makeRepository = (files: Readonly<Record<string, string>>, name?: string): string => {
  if (name !== undefined && !/^[\w.-]+$/u.test(name)) {
    throw new Error(`${name} is no name of one folder.`);
  }
  const throwaway = mkdtempSync(join(tmpdir(), "dm-bench-window-repository-"));
  const folder = name === undefined ? throwaway : join(throwaway, name);
  mkdirSync(folder, { recursive: true });
  made.add(throwaway);
  made.add(folder);
  gitIn(folder, "init", "--quiet", "--initial-branch=main");
  apply(folder, { write: files });
  gitIn(folder, "add", "--all");
  gitIn(folder, "commit", "--quiet", "--message", "The first commit");
  return folder;
};

/** A new throwaway folder that is no Git repository, with the files written in it. */
const makeFolder = (files: Readonly<Record<string, string>>): string => {
  const folder = mkdtempSync(join(tmpdir(), "dm-bench-window-folder-"));
  made.add(folder);
  apply(folder, { write: files });
  return folder;
};

const refuseOtherFolder = (folder: string) => {
  if (!made.has(folder)) {
    throw new Error(`${folder} is no throwaway repository of these tests.`);
  }
};

/** How many of DM Bench's Snapshots the repository holds. */
const snapshotsIn = (folder: string): number => {
  refuseOtherFolder(folder);
  return gitIn(folder, "for-each-ref", "--format=%(refname)", "refs/dm-bench/")
    .split("\n")
    .filter((line) => line.length > 0).length;
};

/**
 * Removes DM Bench's refs of the repository's Snapshots by hand, as a user might, and gives
 * back each ref with the commit it pointed at.
 */
const removeSnapshots = (folder: string): ReadonlyArray<readonly [string, string]> => {
  refuseOtherFolder(folder);
  const refs = gitIn(folder, "for-each-ref", "--format=%(refname) %(objectname)", "refs/dm-bench/")
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line): readonly [string, string] => {
      const [ref, commit, ...rest] = line.split(" ");
      if (ref === undefined || commit === undefined || rest.length > 0) {
        throw new Error(`Git listed a ref as ${line}.`);
      }
      return [ref, commit];
    });
  for (const [ref] of refs) {
    gitIn(folder, "update-ref", "-d", ref);
  }
  return refs;
};

const snapshotRef = /^refs\/dm-bench\/snapshots\/[\w-]+\/[\w-]+\/(?:before|after)$/u;
const commitId = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;

/** Points each ref at its commit again, as `removeSnapshots` gave them back, in one step. */
const restoreSnapshots = (folder: string, refs: ReadonlyArray<readonly [string, string]>) => {
  refuseOtherFolder(folder);
  const wrong = refs.find(([ref, commit]) => !snapshotRef.test(ref) || !commitId.test(commit));
  if (wrong !== undefined) {
    throw new Error(`${wrong.join(" ")} is no ref of a Snapshot with its commit.`);
  }
  execFileSync("git", ["update-ref", "--stdin"], {
    cwd: folder,
    env: gitEnvironment,
    input: `start\n${refs.map(([ref, commit]) => `create ${ref} ${commit}\n`).join("")}commit\n`,
    timeout: 30_000,
  });
};

/** Makes a repository this file made a plain folder again, as a user who removed its `.git`. */
const unmakeRepository = (folder: string) => {
  refuseOtherFolder(folder);
  rmSync(join(folder, ".git"), { recursive: true });
};

/** Removes every repository and folder this file made. */
export const endRepositories = (): void => {
  for (const folder of made) {
    rmSync(folder, { recursive: true, force: true });
  }

  made.clear();
};

/** The browser commands for the repositories of the Window's journeys. */
export const repositoryCommands = {
  makeRepository: (_context: unknown, files: Readonly<Record<string, string>>, name?: string) =>
    makeRepository(files, name),
  makeFolder: (_context: unknown, files: Readonly<Record<string, string>>) => makeFolder(files),
  changeRepository: (_context: unknown, folder: string, changes: FileChanges) => {
    refuseOtherFolder(folder);
    apply(folder, changes);
  },
  snapshotsIn: (_context: unknown, folder: string) => snapshotsIn(folder),
  unmakeRepository: (_context: unknown, folder: string) => unmakeRepository(folder),
  removeSnapshots: (_context: unknown, folder: string) => removeSnapshots(folder),
  restoreSnapshots: (
    _context: unknown,
    folder: string,
    refs: ReadonlyArray<readonly [string, string]>,
  ) => restoreSnapshots(folder, refs),
};
