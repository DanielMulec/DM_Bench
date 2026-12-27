import { Data, Effect } from "effect";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";

import { ChangedFile, LinesChanged, SnapshotTaken, TurnChanges } from "../shapes.ts";
import type { FileChangeKind, SessionId, TurnId } from "../shapes.ts";
import { git } from "./git.ts";
import type { GitFailed } from "./git.ts";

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

const refOf = ({ sessionId, side, turnId }: Omit<SnapshotPlace, "folder">): string =>
  `refs/dm-bench/snapshots/${sessionId}/${turnId}/${side}`;

const refusedAsOutsideAWorkTree = (failed: GitFailed) =>
  failed.code === 128 &&
  (failed.stderr.includes("not a git repository") || failed.stderr.includes("cannot change to"));

const repositoryIndexFoundThroughGit = (folder: string) =>
  Effect.gen(function* () {
    if (!existsSync(folder)) {
      return yield* new NotARepository({ folder });
    }
    const printed = yield* git(folder, [
      "rev-parse",
      "--is-inside-work-tree",
      "--path-format=absolute",
      "--git-path",
      "index",
    ]).pipe(
      Effect.catchIf(refusedAsOutsideAWorkTree, () => Effect.fail(new NotARepository({ folder }))),
    );
    const [inside, index] = printed.split("\n");
    return inside === "true" && index !== undefined && index.length > 0
      ? index
      : yield* new NotARepository({ folder });
  });

const hasCommit = (folder: string) =>
  git(folder, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]).pipe(
    Effect.as(true),
    Effect.catchIf(
      (failed) => failed.code === 1,
      () => Effect.succeed(false),
    ),
  );

const ownIndexFor = (indexFolder: string) =>
  Effect.acquireRelease(
    Effect.promise(async () => {
      await mkdir(indexFolder, { recursive: true, mode: 0o700 });
      return join(indexFolder, `index-${randomUUID()}`);
    }),
    (index) =>
      Effect.promise(() =>
        Promise.all([rm(index, { force: true }), rm(`${index}.lock`, { force: true })]),
      ),
  );

// Git reuses the file dates a copy of the repository's index holds, so that it need not read
// every tracked file again (https://git-scm.com/docs/index-format, "cached stat data").
const startFrom = (repository: string, index: string) =>
  Effect.promise(() =>
    copyFile(repository, index).then(
      () => true,
      () => false,
    ),
  );

/**
 * Captures the Working Folder as it is now: every file Git tracks or that is untracked and not
 * ignored, a nested repository by its commit. It writes Git objects and the one ref
 * `refOf(place)`, and nothing else of the repository's; its index file of its own, in
 * `indexFolder`, is removed at its end, also when it fails.
 */
export const capture = (place: SnapshotPlace, indexFolder: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const { folder } = place;
      const repository = yield* repositoryIndexFoundThroughGit(folder);
      const index = yield* ownIndexFor(indexFolder);
      if (yield* hasCommit(folder)) {
        yield* startFrom(repository, index);
      }
      yield* git(folder, ["add", "--all", "--", "."], index);
      const tree = (yield* git(folder, ["write-tree"], index)).trim();
      const message = `DM Bench Snapshot\n\nSession: ${place.sessionId}\nTurn: ${place.turnId}\nSide: ${place.side}\n`;
      const commit = (yield* git(folder, [
        "commit-tree",
        "--no-gpg-sign",
        "-m",
        message,
        tree,
      ])).trim();
      yield* git(folder, ["update-ref", refOf(place), commit]);
      return new SnapshotTaken({ commit });
    }),
  );

const diffOptions = ["-r", "--no-renames", "--no-ext-diff", "--no-textconv", "-z"];

const kindOf = (status: string): FileChangeKind => {
  switch (status) {
    case "A":
      return "new";
    case "D":
      return "deleted";
    default:
      return "changed";
  }
};

const kindsByPath = (printed: string): ReadonlyMap<string, FileChangeKind> => {
  const fields = printed.split("\0");
  const kinds = new Map<string, FileChangeKind>();
  for (let at = 0; at + 1 < fields.length; at += 2) {
    kinds.set(fields[at + 1] ?? "", kindOf(fields[at] ?? ""));
  }
  return kinds;
};

// `--numstat` prints "-" for both counts of a binary file
// (https://git-scm.com/docs/git-diff-tree#Documentation/git-diff-tree.txt---numstat).
const linesOf = (added: string, removed: string): LinesChanged | null =>
  added === "-" || removed === "-"
    ? null
    : new LinesChanged({ added: Number(added), removed: Number(removed) });

/** The list of changes from the Snapshot `before` to the Snapshot `after`, in path order. */
export const changesBetween = (folder: string, before: SnapshotTaken, after: SnapshotTaken) =>
  Effect.gen(function* () {
    const between = [before.commit, after.commit];
    const kinds = kindsByPath(
      yield* git(folder, ["diff-tree", ...diffOptions, "--name-status", ...between]),
    );
    const counted = yield* git(folder, ["diff-tree", ...diffOptions, "--numstat", ...between]);
    const files = counted.split("\0").flatMap((record) => {
      const [added = "", removed = "", ...rest] = record.split("\t");
      const path = rest.join("\t");
      return path.length === 0
        ? []
        : [
            new ChangedFile({
              path,
              change: kinds.get(path) ?? "changed",
              lines: linesOf(added, removed),
            }),
          ];
    });
    return new TurnChanges({
      files,
      fileCount: files.length,
      added: files.reduce((sum, file) => sum + (file.lines?.added ?? 0), 0),
      removed: files.reduce((sum, file) => sum + (file.lines?.removed ?? 0), 0),
    });
  });
