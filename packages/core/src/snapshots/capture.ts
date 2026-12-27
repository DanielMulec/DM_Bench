import { Data, Effect } from "effect";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, mkdir, rm, stat, utimes } from "node:fs/promises";
import { isAbsolute, join } from "node:path";

import { ChangedFile, LinesChanged, SnapshotTaken, TurnChanges } from "../shapes.ts";
import type { FileChangeKind, SessionId, TurnId } from "../shapes.ts";
import { git, GitFailed } from "./git.ts";

/** Which end of a Turn a Snapshot is of. */
export type TurnSide = "before" | "after";

/** Where a Snapshot is captured: the Working Folder, and the Session and Turn it is of. */
export interface SnapshotPlace {
  readonly folder: string;
  readonly sessionId: SessionId;
  readonly turnId: TurnId;
  readonly side: TurnSide;
}

class NotARepository extends Data.TaggedError("NotARepository")<{
  readonly folder: string;
}> {}

class IndexFileFailed extends Data.TaggedError("IndexFileFailed")<{
  readonly file: string;
  readonly cause: unknown;
}> {}

/** The ref that points at a Snapshot, under a name of DM Bench's own. */
export const refOf = ({ sessionId, side, turnId }: Omit<SnapshotPlace, "folder">): string =>
  `refs/dm-bench/snapshots/${sessionId}/${turnId}/${side}`;

const refusedAsOutsideAWorkTree = (failed: GitFailed) =>
  failed.code === 128 &&
  (failed.stderr.includes("not a git repository") || failed.stderr.includes("cannot change to"));

const printedWrong = (args: ReadonlyArray<string>, printed: string) =>
  new GitFailed({ args, missing: false, code: 0, stderr: `Unreadable output: ${printed}` });

const objectId = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/u;

const objectIdOf = (args: ReadonlyArray<string>, printed: string) => {
  const id = printed.endsWith("\n") ? printed.slice(0, -1) : printed;
  return objectId.test(id) ? Effect.succeed(id) : Effect.fail(printedWrong(args, printed));
};

const discovery = ["rev-parse", "--is-inside-work-tree", "--path-format=absolute", "--git-path"];

const repositoryIndexFoundThroughGit = (folder: string) =>
  Effect.gen(function* () {
    if (!existsSync(folder)) {
      return yield* new NotARepository({ folder });
    }
    const args = [...discovery, "index"];
    const printed = yield* git(folder, args).pipe(
      Effect.catchIf(refusedAsOutsideAWorkTree, () => Effect.fail(new NotARepository({ folder }))),
    );
    const lines = printed.split("\n");
    const [inside, index, rest] = lines;
    if (inside === "false") {
      return yield* new NotARepository({ folder });
    }
    return inside === "true" &&
      index !== undefined &&
      isAbsolute(index) &&
      rest === "" &&
      lines.length === 3
      ? index
      : yield* printedWrong(args, printed);
  });

const hasCommit = (folder: string) =>
  git(folder, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]).pipe(
    Effect.as(true),
    Effect.catchIf(
      (failed) => failed.code === 1,
      () => Effect.succeed(false),
    ),
  );

const onIndexFile = <A>(file: string, act: () => Promise<A>) =>
  Effect.uninterruptible(
    Effect.tryPromise({ try: act, catch: (cause) => new IndexFileFailed({ file, cause }) }),
  );

const ownIndexFor = (indexFolder: string) =>
  Effect.acquireRelease(
    Effect.map(
      onIndexFile(indexFolder, () => mkdir(indexFolder, { recursive: true, mode: 0o700 })),
      () => join(indexFolder, `index-${randomUUID()}`),
    ),
    (index) =>
      onIndexFile(index, () =>
        Promise.all([rm(index, { force: true }), rm(`${index}.lock`, { force: true })]),
      ).pipe(
        Effect.catchTag("IndexFileFailed", (failed) =>
          Effect.logWarning("An index file of a capture could not be removed.", failed),
        ),
      ),
  );

const isMissing = (cause: unknown) =>
  cause instanceof Error && "code" in cause && cause.code === "ENOENT";

// Git reuses the file dates a copy of the repository's index holds, so that it need not read
// every tracked file again, and rechecks an entry as new as the index file itself
// (https://git-scm.com/docs/racy-git); the copy is dated a second before its source, as T3 Code
// dates its own (`references/t3code/apps/server/src/vcs/GitVcsDriver.ts:1891-1892`).
const startFromRepositoryIndex = (repositoryIndex: string, index: string) =>
  onIndexFile(index, async () => {
    try {
      const { mtimeMs } = await stat(repositoryIndex);
      await copyFile(repositoryIndex, index);
      const second = Math.floor((mtimeMs - 1) / 1000);
      await utimes(index, second, second);
    } catch (error) {
      if (!isMissing(error)) {
        throw error;
      }
    }
  });

// An entry marked "assume unchanged" is not checked by `git add`
// (https://git-scm.com/docs/git-update-index#_using_assume_unchanged_bit); `ls-files -v` tags
// it with a lower-case letter (https://git-scm.com/docs/git-ls-files#Documentation/git-ls-files.txt--v).
const checkEveryTrackedFile = Effect.fnUntraced(function* (folder: string, index: string) {
  const listed = yield* git(folder, ["ls-files", "-v", "-z"], { index });
  const assumed = listed
    .split("\0")
    .flatMap((entry) => (/^[a-z] /u.test(entry) ? [entry.slice(2)] : []));
  if (assumed.length > 0) {
    yield* git(folder, ["update-index", "--no-assume-unchanged", "-z", "--stdin"], {
      index,
      input: `${assumed.join("\0")}\0`,
    });
  }
});

/**
 * Captures the Working Folder as it is now: every file Git tracks or that is untracked and not
 * ignored, a nested repository by its commit. It writes Git objects and the one ref of the
 * Snapshot, and nothing else of the repository's; its index file of its own, in
 * `indexFolder`, is removed at its end, also when it fails.
 */
export const capture = (place: SnapshotPlace, indexFolder: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const { folder } = place;
      const repositoryIndex = yield* repositoryIndexFoundThroughGit(folder);
      const index = yield* ownIndexFor(indexFolder);
      if (yield* hasCommit(folder)) {
        yield* startFromRepositoryIndex(repositoryIndex, index);
        yield* checkEveryTrackedFile(folder, index);
      }
      yield* git(folder, ["add", "--all", "--", "."], { index });
      const writeTree = ["write-tree"];
      const tree = yield* objectIdOf(writeTree, yield* git(folder, writeTree, { index }));
      const message = `DM Bench Snapshot\n\nSession: ${place.sessionId}\nTurn: ${place.turnId}\nSide: ${place.side}\n`;
      const commitTree = ["commit-tree", "--no-gpg-sign", "-m", message, tree];
      const commit = yield* objectIdOf(commitTree, yield* git(folder, commitTree));
      yield* git(folder, ["update-ref", "--no-deref", refOf(place), commit]);
      return new SnapshotTaken({ commit });
    }),
  );

const diffOptions = ["-r", "--no-renames", "--no-ext-diff", "--no-textconv", "-z"];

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

/** The list of changes from the Snapshot `before` to the Snapshot `after`, in path order. */
export const changesBetween = (folder: string, before: SnapshotTaken, after: SnapshotTaken) =>
  Effect.gen(function* () {
    const between = [before.commit, after.commit];
    const nameStatus = ["diff-tree", ...diffOptions, "--name-status", ...between];
    const numstat = ["diff-tree", ...diffOptions, "--numstat", ...between];
    const namesPrinted = yield* git(folder, nameStatus);
    const countsPrinted = yield* git(folder, numstat);
    const byPath = kindsByPath(namesPrinted);
    const files = byPath === null ? null : filesOf(countsPrinted, byPath);
    if (files === null) {
      return yield* printedWrong(numstat, `${namesPrinted}\n${countsPrinted}`);
    }
    return new TurnChanges({
      files,
      fileCount: files.length,
      added: files.reduce((sum, file) => sum + (file.lines?.added ?? 0), 0),
      removed: files.reduce((sum, file) => sum + (file.lines?.removed ?? 0), 0),
    });
  });
