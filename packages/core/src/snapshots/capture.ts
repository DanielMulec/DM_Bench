import { Data, Effect, Option } from "effect";
import { randomUUID } from "node:crypto";
import { copyFile, mkdir, rm, stat, utimes } from "node:fs/promises";
import { join } from "node:path";

import type { SessionId, TurnId } from "../shapes.ts";
import { git, isObjectId, recordsOf, unreadable } from "./git.ts";
import type { GitFailed, GitRun } from "./git.ts";
import { filtersOf, repositoryOf, whereNoRepository } from "./repository.ts";
import { stageFolder } from "./staging.ts";

type TurnSide = "before" | "after";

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

const objectIdOf = (args: ReadonlyArray<string>, printed: string) => {
  const id = printed.endsWith("\n") ? printed.slice(0, -1) : printed;
  return isObjectId(id) ? Effect.succeed(id) : Effect.fail(unreadable(args, printed));
};

const objectIdPrinted = (folder: string, args: ReadonlyArray<string>, run: GitRun = {}) =>
  Effect.flatMap(git(folder, args, run), (printed) => objectIdOf(args, printed));

// `rev-parse --verify --quiet` ends with 1 and says nothing where a name stands for no commit
// (https://git-scm.com/docs/git-rev-parse); any other failure tells nothing of the name.
const commitNamed = (folder: string, name: string) =>
  objectIdPrinted(folder, ["rev-parse", "--verify", "--quiet", `${name}^{commit}`]).pipe(
    Effect.asSome,
    Effect.catchIf(
      (failed) => failed.code === 1 && failed.stderr === "",
      () => Effect.succeedNone,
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
export const treeBelow = (folder: string, whole: string, prefix: string) => {
  const below = ["rev-parse", "--verify", "--quiet", `${whole}:${prefix.slice(0, -1)}`];
  return objectIdPrinted(folder, below).pipe(
    Effect.catchIf(
      (failed) => failed.code === 1,
      () => objectIdPrinted(folder, ["mktree"]),
    ),
  );
};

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

export const commitOf = (place: SnapshotPlace, indexFolder: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const { folder } = place;
      const repository = yield* repositoryOf(folder);
      const headAheadOfTheFiles = yield* commitNamed(folder, "HEAD");
      const index = yield* ownIndexFor(indexFolder);
      // Git rereads a file through its filter also as it writes an index that holds the file
      // as new as the index itself (https://git-scm.com/docs/racy-git).
      const filters = yield* filtersOf(folder);
      const run: GitRun = { index, config: filters.config };
      yield* startFromRepositoryIndex(repository.index, index);
      yield* unmarkAssumedUnchanged(folder, run);
      yield* stageFolder({ folder, prefix: repository.prefix, excluded: filters.excluded, run });
      yield* dropConflictsLeft(repository.top, run);
      const whole = yield* objectIdPrinted(folder, ["write-tree"], run);
      const tree =
        repository.prefix === "" ? whole : yield* treeBelow(folder, whole, repository.prefix);
      const message = `DM Bench Snapshot\n\nSession: ${place.sessionId}\nTurn: ${place.turnId}\nSide: ${place.side}\n`;
      const parents = Option.match(headAheadOfTheFiles, {
        onNone: () => [],
        onSome: (commit) => ["-p", commit],
      });
      return yield* objectIdPrinted(folder, [
        "commit-tree",
        "--no-gpg-sign",
        ...parents,
        "-m",
        message,
        tree,
      ]);
    }),
  );

// An empty old value has `update-ref` write no ref that stands already
// (https://git-scm.com/docs/git-update-ref).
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

export const commitAtRef = (
  place: SnapshotPlace,
): Effect.Effect<Option.Option<string>, GitFailed> =>
  commitNamed(place.folder, refOf(place)).pipe(
    whereNoRepository(place.folder, Option.none<string>()),
  );

// `for-each-ref --points-at` lists only refs at that object
// (https://git-scm.com/docs/git-for-each-ref#Documentation/git-for-each-ref.txt---points-atobject).
export const isHeldByARef = (
  { folder, sessionId }: Omit<PlaceOfTurn, "turnId">,
  commit: string,
): Effect.Effect<boolean, GitFailed> => {
  const listing = [
    "for-each-ref",
    "--count=1",
    "--format=%(objectname)",
    `--points-at=${commit}`,
    refsOfSession(sessionId),
  ];
  return git(folder, listing).pipe(
    whereNoRepository(folder, ""),
    Effect.flatMap((listed) =>
      listed === "" || listed === `${commit}\n`
        ? Effect.succeed(listed !== "")
        : Effect.fail(unreadable(listing, listed)),
    ),
  );
};

export const dropRefAt = (place: SnapshotPlace, commit: string) =>
  Effect.asVoid(git(place.folder, ["update-ref", "--no-deref", "-d", refOf(place), commit]));

export const removeRefsOf = (folder: string, sessionId: SessionId) =>
  Effect.gen(function* () {
    // `for-each-ref` takes a pattern that ends in `/` as every ref below it, and
    // `update-ref --stdin` makes its changes all or none
    // (https://git-scm.com/docs/git-for-each-ref, https://git-scm.com/docs/git-update-ref).
    const listing = ["for-each-ref", "--format=%(refname)", refsOfSession(sessionId)];
    const listed = yield* git(folder, listing).pipe(whereNoRepository(folder, ""));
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
