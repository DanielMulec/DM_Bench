import { Data, Effect } from "effect";
import type { Option } from "effect";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { copyFile, mkdir, rm, stat, utimes } from "node:fs/promises";
import { join } from "node:path";

import type { SessionId, TurnId } from "../shapes.ts";
import { git, recordsOf, unreadable } from "./git.ts";
import type { GitFailed, GitRun } from "./git.ts";
import {
  filtersOf,
  foundNoRepository,
  refusedAsOutsideAWorkTree,
  repositoryOf,
} from "./repository.ts";

export type TurnSide = "before" | "after";

/** A Turn whose Snapshots are of the Working Folder `folder`. */
export interface PlaceOfTurn {
  readonly folder: string;
  readonly sessionId: SessionId;
  readonly turnId: TurnId;
}

export interface SnapshotPlace extends PlaceOfTurn {
  readonly side: TurnSide;
}

class IndexFileFailed extends Data.TaggedError("IndexFileFailed")<{
  readonly file: string;
  readonly cause: unknown;
}> {}

const refsOfSession = (sessionId: SessionId) => `refs/dm-bench/snapshots/${sessionId}/`;

const refOf = ({ sessionId, side, turnId }: Omit<SnapshotPlace, "folder">): string =>
  `${refsOfSession(sessionId)}${turnId}/${side}`;

const objectId = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/u;

const objectIdOf = (args: ReadonlyArray<string>, printed: string) => {
  const id = printed.endsWith("\n") ? printed.slice(0, -1) : printed;
  return objectId.test(id) ? Effect.succeed(id) : Effect.fail(unreadable(args, printed));
};

const objectIdPrinted = (folder: string, args: ReadonlyArray<string>, run: GitRun = {}) =>
  Effect.flatMap(git(folder, args, run), (printed) => objectIdOf(args, printed));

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

// Git reuses the file dates a copy of the index holds and rechecks an entry as new as the index
// file (https://git-scm.com/docs/racy-git); the copy is dated to a whole second below its
// source's time, as T3 Code dates its own (#65).
const startFromRepositoryIndex = (repositoryIndex: string, index: string) =>
  onIndexFile(index, async () => {
    try {
      const { mtimeMs } = await stat(repositoryIndex);
      await copyFile(repositoryIndex, index);
      const wholeSecondBefore = Math.floor((mtimeMs - 1) / 1000);
      await utimes(index, wholeSecondBefore, wholeSecondBefore);
    } catch (error) {
      if (!isMissing(error)) {
        throw error;
      }
    }
  });

// An entry marked "assume unchanged" is not checked by `git add`
// (https://git-scm.com/docs/git-update-index#_using_assume_unchanged_bit); `ls-files -v` tags
// it with a lower-case letter (https://git-scm.com/docs/git-ls-files#Documentation/git-ls-files.txt--v).
const unmarkAssumedUnchanged = Effect.fnUntraced(function* (folder: string, run: GitRun) {
  const listing = ["ls-files", "-v", "-z"];
  const entries = yield* recordsOf(listing, yield* git(folder, listing, run), "\0");
  if (entries.some((entry) => !/^\S .+$/su.test(entry))) {
    return yield* unreadable(listing, entries.join("\0"));
  }
  const assumed = entries.flatMap((entry) => (/^[a-z] /u.test(entry) ? [entry.slice(2)] : []));
  if (assumed.length > 0) {
    yield* git(folder, ["update-index", "--no-assume-unchanged", "-z", "--stdin"], {
      ...run,
      input: `${assumed.join("\0")}\0`,
    });
  }
});

// `<tree>:<path>` names the tree a tree holds at that path, and `rev-parse --verify --quiet`
// exits with 1 when there is none (https://git-scm.com/docs/gitrevisions#_specifying_revisions);
// `mktree` with nothing to read writes the empty tree (https://git-scm.com/docs/git-mktree).
const treeOfFolder = Effect.fnUntraced(function* (folder: string, run: GitRun, prefix: string) {
  const whole = yield* objectIdPrinted(folder, ["write-tree"], run);
  if (prefix === "") {
    return whole;
  }
  const below = ["rev-parse", "--verify", "--quiet", `${whole}:${prefix.slice(0, -1)}`];
  return yield* objectIdPrinted(folder, below).pipe(
    Effect.catchIf(
      (failed) => failed.code === 1,
      () => objectIdPrinted(folder, ["mktree"]),
    ),
  );
});

const unmergedEntry = /^\d{6} [0-9a-f]{40}(?:[0-9a-f]{24})? [123]\t(.+)$/su;

// An index that holds a file in conflict writes no tree (https://git-scm.com/docs/git-write-tree),
// and `update-index --force-remove` takes it out (https://git-scm.com/docs/git-update-index).
// U+FFFD stands for bytes that are no UTF-8 (https://encoding.spec.whatwg.org/#utf-8-decoder).
const dropConflictsLeft = Effect.fnUntraced(function* (top: string, run: GitRun) {
  const listing = ["ls-files", "--unmerged", "-z"];
  const entries = yield* recordsOf(listing, yield* git(top, listing, run), "\0");
  const paths = entries.map((entry) => unmergedEntry.exec(entry)?.[1]);
  if (paths.some((path) => path === undefined || path.includes("\uFFFD"))) {
    return yield* unreadable(listing, entries.join("\0"));
  }
  const left = [...new Set(paths.flatMap((path) => path ?? []))];
  if (left.length > 0) {
    yield* git(top, ["update-index", "--force-remove", "-z", "--stdin"], {
      ...run,
      input: `${left.join("\0")}\0`,
    });
  }
});

/**
 * Captures the Working Folder as a commit of each file Git tracks or does not ignore under it but
 * one in conflict once staged; a file whose filter a pathspec names is taken as the index holds it.
 * It runs no filter, writes only objects, and removes its index file at its end, also on failure.
 */
export const commitOf = (place: SnapshotPlace, indexFolder: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const { folder } = place;
      const repository = yield* repositoryOf(folder);
      const index = yield* ownIndexFor(indexFolder);
      // Git rereads a file through its filter also as it writes an index that holds the file
      // as new as the index itself (https://git-scm.com/docs/racy-git).
      const filters = yield* filtersOf(folder);
      const run: GitRun = { index, config: filters.config };
      yield* startFromRepositoryIndex(repository.index, index);
      yield* unmarkAssumedUnchanged(folder, run);
      yield* git(folder, ["add", "--all", "--", ".", ...filters.excluded], run);
      yield* dropConflictsLeft(repository.top, run);
      const tree = yield* treeOfFolder(folder, run, repository.prefix);
      const message = `DM Bench Snapshot\n\nSession: ${place.sessionId}\nTurn: ${place.turnId}\nSide: ${place.side}\n`;
      return yield* objectIdPrinted(folder, ["commit-tree", "--no-gpg-sign", "-m", message, tree]);
    }),
  );

// An empty old value has `update-ref` write no ref that stands already
// (https://git-scm.com/docs/git-update-ref).
/**
 * Points the Snapshot's ref at the commit `commitOf` answered, which makes it the Snapshot. The ref of
 * one after a Turn is written once: this fails where it stands already.
 */
export const pointRefAt = (place: SnapshotPlace, commit: string) =>
  Effect.asVoid(
    git(place.folder, [
      "update-ref",
      "--no-deref",
      refOf(place),
      commit,
      ...(place.side === "after" ? [""] : []),
    ]),
  );

// `rev-parse --verify --quiet` ends with 1 and says nothing where there is no such ref
// (https://git-scm.com/docs/git-rev-parse); any other failure tells nothing of the ref.
/** The commit the Snapshot's ref points at; none where Git finds no such ref, or no repository. */
export const commitAtRef = (
  place: SnapshotPlace,
): Effect.Effect<Option.Option<string>, GitFailed> => {
  const args = ["rev-parse", "--verify", "--quiet", `${refOf(place)}^{commit}`];
  return objectIdPrinted(place.folder, args).pipe(
    Effect.asSome,
    Effect.catchIf(
      (failed) => (failed.code === 1 && failed.stderr === "") || foundNoRepository(failed),
      () => Effect.succeedNone,
    ),
  );
};

/** Removes the Snapshot's ref again, while it still points at the commit `pointRefAt` wrote. */
export const dropRefAt = (place: SnapshotPlace, commit: string) =>
  Effect.asVoid(git(place.folder, ["update-ref", "--no-deref", "-d", refOf(place), commit]));

/**
 * Removes every ref of the Session's Snapshots from the folder's repository, and no other; a
 * folder that is gone or no repository holds none.
 */
export const removeRefsOf = (folder: string, sessionId: SessionId) =>
  Effect.gen(function* () {
    if (!existsSync(folder)) {
      return;
    }
    // `for-each-ref` takes a pattern that ends in `/` as every ref below it, and
    // `update-ref --stdin` makes its changes all or none
    // (https://git-scm.com/docs/git-for-each-ref, https://git-scm.com/docs/git-update-ref).
    const listing = ["for-each-ref", "--format=%(refname)", refsOfSession(sessionId)];
    const listed = yield* git(folder, listing).pipe(
      Effect.catchIf(refusedAsOutsideAWorkTree, () => Effect.succeed("")),
    );
    const refs = yield* recordsOf(listing, listed, "\n");
    const ofTheSession = (ref: string) =>
      ref.startsWith(refsOfSession(sessionId)) &&
      /^[^/\s]+\/(?:before|after)$/u.test(ref.slice(refsOfSession(sessionId).length));
    if (!refs.every(ofTheSession)) {
      return yield* unreadable(listing, listed);
    }
    if (refs.length > 0) {
      yield* git(folder, ["update-ref", "--no-deref", "--stdin"], {
        input: refs.map((ref) => `delete ${ref}\n`).join(""),
      });
    }
  });
