import { Effect } from "effect";

import { ChangedFile, LinesChanged, TurnChanges } from "../shapes.ts";
import type { FileChangeKind, SnapshotTaken } from "../shapes.ts";
import { git, unreadable } from "./git.ts";

// The list of a Turn's changes holds 200 files at most (#63).
const filesListed = 200;

export const diffOptions = ["-r", "--no-renames", "--no-ext-diff", "--no-textconv", "-z"];

const kinds: Readonly<Record<string, FileChangeKind>> = {
  A: "new",
  D: "deleted",
  M: "changed",
  T: "changed",
};

const kindsByPath = (printed: string): ReadonlyMap<string, FileChangeKind> | null => {
  const fields = printed.split("\0");
  if (fields.pop() !== "" || fields.length % 2 !== 0) {
    return null;
  }
  const byPath = new Map<string, FileChangeKind>();
  for (let at = 0; at < fields.length; at += 2) {
    const kind = kinds[fields[at] ?? ""];
    const path = fields[at + 1] ?? "";
    if (kind === undefined || path.length === 0) {
      return null;
    }
    byPath.set(path, kind);
  }
  return byPath;
};

const count = /^\d+$/u;

// `--numstat` prints "-" for both counts of a binary file
// (https://git-scm.com/docs/git-diff-tree#Documentation/git-diff-tree.txt---numstat).
const linesOf = (added: string, removed: string): LinesChanged | null | undefined => {
  if (added === "-" && removed === "-") {
    return null;
  }
  return count.test(added) && count.test(removed)
    ? new LinesChanged({ added: Number(added), removed: Number(removed) })
    : undefined;
};

const filesOf = (printed: string, byPath: ReadonlyMap<string, FileChangeKind>) => {
  const records = printed.split("\0");
  if (records.pop() !== "" || records.length !== byPath.size) {
    return null;
  }
  const files: Array<ChangedFile> = [];
  for (const record of records) {
    const [added = "", removed = "", ...rest] = record.split("\t");
    const path = rest.join("\t");
    const change = byPath.get(path);
    const lines = linesOf(added, removed);
    if (change === undefined || lines === undefined) {
      return null;
    }
    files.push(new ChangedFile({ path, change, lines }));
  }
  return files;
};

export const listOf = (files: ReadonlyArray<ChangedFile>, fileCount = files.length) =>
  new TurnChanges({
    files: files.slice(0, filesListed),
    fileCount,
    added: files.reduce((sum, file) => sum + (file.lines?.added ?? 0), 0),
    removed: files.reduce((sum, file) => sum + (file.lines?.removed ?? 0), 0),
  });

const nameStatus = ["diff-tree", ...diffOptions, "--name-status"];

export const uncountedChangesBetween = (
  folder: string,
  before: SnapshotTaken,
  after: SnapshotTaken,
) =>
  Effect.gen(function* () {
    const args = [...nameStatus, before.commit, after.commit];
    const printed = yield* git(folder, args);
    const byPath = kindsByPath(printed);
    if (byPath === null) {
      return yield* unreadable(args, printed);
    }
    const lines = new LinesChanged({ added: 0, removed: 0 });
    return listOf([...byPath].map(([path, change]) => new ChangedFile({ path, change, lines })));
  });

export const changesBetween = (
  folder: string,
  before: SnapshotTaken,
  after: SnapshotTaken,
  pathsKept: Effect.Effect<ReadonlySet<string> | null>,
) =>
  Effect.gen(function* () {
    const between = [before.commit, after.commit];
    const numstat = ["diff-tree", ...diffOptions, "--numstat", ...between];
    const namesPrinted = yield* git(folder, [...nameStatus, ...between]);
    const countsPrinted = yield* git(folder, numstat);
    const byPath = kindsByPath(namesPrinted);
    const differing = byPath === null ? null : filesOf(countsPrinted, byPath);
    if (differing === null) {
      return yield* unreadable(numstat, `${namesPrinted}\n${countsPrinted}`);
    }
    const kept = differing.length === 0 ? null : yield* pathsKept;
    const files = kept === null ? differing : differing.filter(({ path }) => kept.has(path));
    return listOf(files);
  });
