import { ChangesUnavailable } from "@dm-bench/core/shapes";
import type { Turn, TurnChangeLines } from "@dm-bench/core/shapes";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  benchRefs,
  callsNotedIn,
  commitOf,
  committed,
  lastTurn,
  listOf,
  repository,
  totalsOf,
  turnIn,
  untilAfterSnapshot,
  withGit,
} from "./test-support/snapshot-turns.ts";
import {
  gitIn,
  gitWith,
  gitYearsAgoIn,
  throwawayFolder,
  write,
} from "./test-support/throwaway-folders.ts";

type Files = Readonly<Record<string, string>>;

const commit = (folder: string, files: Files, git = gitIn) => {
  write(folder, files);
  git(folder, "add", "--all");
  git(folder, "commit", "--quiet", "--message", `Commit ${Object.keys(files).join(", ")}`);
};

const withUpstream = Effect.fnUntraced(function* (folder: string) {
  const beside = yield* throwawayFolder("dm-bench-snapshot-upstream-");
  const remote = join(beside, "remote.git");
  const theirs = join(beside, "theirs");
  gitIn(beside, "init", "--quiet", "--bare", "--initial-branch=main", remote);
  gitIn(folder, "remote", "add", "origin", remote);
  gitIn(folder, "push", "--quiet", "--set-upstream", "origin", "main");
  gitIn(folder, "remote", "set-head", "origin", "main");
  gitIn(beside, "clone", "--quiet", remote, theirs);
  return {
    gets: (files: Files, git = gitIn, branch = "main") => {
      gitIn(theirs, "pull", "--quiet", "--ff-only");
      commit(theirs, files, git);
      gitIn(theirs, "push", "--quiet", "origin", `HEAD:refs/heads/${branch}`);
    },
    getsABranch: (name: string, files: Files, { orphan = false } = {}) => {
      gitIn(theirs, "checkout", "--quiet", orphan ? "--orphan" : "-b", name);
      commit(theirs, files);
      gitIn(theirs, "push", "--quiet", "origin", name);
      gitIn(theirs, "checkout", "--quiet", "main");
    },
  };
});

const repositoryWithUpstream = Effect.gen(function* () {
  const folder = yield* repository(committed);
  return { folder, upstream: yield* withUpstream(folder) };
});

const pull = (folder: string) => gitIn(folder, "pull", "--quiet", "--ff-only");

const pathsOf = (turn: Turn | undefined) => turn?.changes?.files.map(({ path }) => path);

const pathsIn = ({ changes, files }: TurnChangeLines) => ({
  listed: changes.files.map(({ path }) => path),
  withLines: files.map(({ path }) => path),
});

const parentsOf = (folder: string, snapshot: Parameters<typeof commitOf>[0]) =>
  gitIn(folder, "log", "-1", "--format=%P", commitOf(snapshot)).trim();

describe("the `HEAD` a Snapshot records", () => {
  it.effect("is its commit's parent, each that of its own moment, and no branch holds it", () =>
    Effect.gen(function* () {
      const folder = yield* repository(committed);
      const atTheStart = gitIn(folder, "rev-parse", "HEAD").trim();

      const { turn } = yield* turnIn(folder, () => commit(folder, { "mine.txt": "mine\n" }));

      const atTheEnd = gitIn(folder, "rev-parse", "HEAD").trim();
      assert.notStrictEqual(atTheEnd, atTheStart);
      assert.strictEqual(parentsOf(folder, turn?.snapshots?.before), atTheStart);
      assert.strictEqual(parentsOf(folder, turn?.snapshots?.after ?? undefined), atTheEnd);
      assert.strictEqual(benchRefs(folder).length, 2);
      assert.strictEqual(
        gitIn(
          folder,
          "for-each-ref",
          "refs/heads",
          "--contains",
          commitOf(turn?.snapshots?.before),
        ),
        "",
      );
    }),
  );

  it.effect(
    "is none in a repository without a commit, and a Turn that begins there and pulls lists every file",
    () =>
      Effect.gen(function* () {
        const { folder: elsewhere } = yield* repositoryWithUpstream;
        const remote = gitIn(elsewhere, "remote", "get-url", "origin").trim();
        const folder = yield* repository({}, false);

        const { turn } = yield* turnIn(folder, () => {
          gitIn(folder, "pull", "--quiet", remote, "main");
        });

        assert.strictEqual(parentsOf(folder, turn?.snapshots?.before), "");
        assert.deepStrictEqual(pathsOf(turn), [".gitignore", "a.txt", "b.txt", "c.txt"]);
      }),
  );
});

describe("the files Git brought in during a Turn", () => {
  it.effect(
    "of a pull are not in its list nor in its totals, while an own edit on top of a pulled file, an untracked file and a commit of the Turn's own are",
    () =>
      Effect.gen(function* () {
        const { folder, upstream } = yield* repositoryWithUpstream;
        upstream.gets({ "years-ago.txt": "theirs\n" }, gitYearsAgoIn);

        const { turn } = yield* turnIn(folder, () => {
          upstream.gets({ "a.txt": "zero\none\ntwo\nthree\n", "b.txt": "theirs\n" });
          upstream.gets({ "theirs.txt": "theirs\n" });
          pull(folder);
          commit(folder, { "mine.txt": "mine\n" });
          write(folder, { "a.txt": "zero\none\ntwo\nthree\nfour\n", "n.txt": "new\n" });
        });

        assert.deepStrictEqual(listOf(turn), [
          ["a.txt", "changed", 2, 0],
          ["mine.txt", "new", 1, 0],
          ["n.txt", "new", 1, 0],
        ]);
        assert.deepStrictEqual(totalsOf(turn), [3, 4, 0]);
      }),
  );

  for (const { from, upstreamsBranch } of [
    { from: "the upstream's branch", upstreamsBranch: "main" },
    { from: "a branch whose name holds U+FFFD", upstreamsBranch: "\uFFFD" },
  ]) {
    it.effect(`of a fetch and a fast-forward to ${from} are not in its list`, () =>
      Effect.gen(function* () {
        const { folder, upstream } = yield* repositoryWithUpstream;

        const { turn } = yield* turnIn(folder, () => {
          upstream.gets({ "theirs.txt": "theirs\n" }, gitIn, upstreamsBranch);
          gitIn(folder, "fetch", "--quiet");
          gitIn(folder, "merge", "--quiet", "--ff-only", `origin/${upstreamsBranch}`);
          commit(folder, { "mine.txt": "mine\n" });
        });

        assert.deepStrictEqual(pathsOf(turn), ["mine.txt"]);
      }),
    );
  }

  it.effect("are not in its list either where only the logs of remote-tracking refs are kept", () =>
    Effect.gen(function* () {
      const { folder, upstream } = yield* repositoryWithUpstream;

      const { turn } = yield* turnIn(folder, () => {
        upstream.gets({ "theirs.txt": "theirs\n" });
        pull(folder);
        write(folder, { "n.txt": "new\n" });
        rmSync(join(folder, ".git", "logs", "HEAD"));
        rmSync(join(folder, ".git", "logs", "refs", "heads"), { recursive: true });
      });

      assert.deepStrictEqual(pathsOf(turn), ["n.txt"]);
    }),
  );

  it.effect("leave an empty list where the Turn did nothing but pull", () =>
    Effect.gen(function* () {
      const { folder, upstream } = yield* repositoryWithUpstream;

      const { turn } = yield* turnIn(folder, () => {
        upstream.gets({ "theirs.txt": "theirs\n" });
        pull(folder);
      });

      assert.deepStrictEqual(totalsOf(turn), [0, 0, 0]);
    }),
  );

  it.effect(
    "keep a file that was not committed as the Turn began and that the pull holds too",
    () =>
      Effect.gen(function* () {
        const { folder, upstream } = yield* repositoryWithUpstream;
        write(folder, { "draft.txt": "draft\n" });

        const { turn } = yield* turnIn(folder, () => {
          upstream.gets({ "draft.txt": "theirs\n", "theirs.txt": "theirs\n" });
          rmSync(join(folder, "draft.txt"));
          pull(folder);
        });

        assert.deepStrictEqual(pathsOf(turn), ["draft.txt"]);
      }),
  );

  it.effect(
    "of a rebase onto the upstream are not in its list, while the local commits it rewrote are",
    () =>
      Effect.gen(function* () {
        const { folder, upstream } = yield* repositoryWithUpstream;
        commit(folder, { "a.txt": "one\ntwo\nthree\nmine\n" });

        const { turn } = yield* turnIn(folder, () => {
          commit(folder, { "mine.txt": "mine\n" });
          upstream.gets({ "a.txt": "theirs\none\ntwo\nthree\n", "theirs.txt": "theirs\n" });
          gitIn(folder, "pull", "--quiet", "--rebase");
        });

        assert.deepStrictEqual(pathsOf(turn), ["a.txt", "mine.txt"]);
      }),
  );

  it.effect("keep what a commit held that `HEAD` left behind before the pull", () =>
    Effect.gen(function* () {
      const { folder, upstream } = yield* repositoryWithUpstream;
      commit(folder, { "left-behind.txt": "mine\n" });

      const { turn } = yield* turnIn(folder, () => {
        gitIn(folder, "reset", "--quiet", "--hard", "HEAD~1");
        upstream.gets({ "theirs.txt": "theirs\n" });
        pull(folder);
      });

      assert.deepStrictEqual(listOf(turn), [["left-behind.txt", "deleted", 0, 1]]);
    }),
  );

  it.effect("keep what a commit without a parent holds that the Turn made", () =>
    Effect.gen(function* () {
      const { folder } = yield* repositoryWithUpstream;

      const { turn } = yield* turnIn(folder, () => {
        gitIn(folder, "checkout", "--quiet", "--orphan", "fresh");
        commit(folder, { "mine.txt": "mine\n" });
      });

      assert.deepStrictEqual(pathsOf(turn), ["mine.txt"]);
    }),
  );

  it.effect("of a Project in a subfolder are found by their paths from that folder on", () =>
    Effect.gen(function* () {
      const { folder: top, upstream } = yield* repositoryWithUpstream;
      const folder = join(top, "app");
      commit(top, { "app/a.txt": "one\n" });
      gitIn(top, "push", "--quiet");

      const { turn } = yield* turnIn(folder, () => {
        upstream.gets({ "app/theirs.txt": "theirs\n", "mine.txt": "theirs\n" });
        pull(top);
        commit(top, { "app/mine.txt": "mine\n", "theirs.txt": "mine\n" });
        write(folder, { "a.txt": "one\ntwo\n" });
      });

      assert.deepStrictEqual(pathsOf(turn), ["a.txt", "mine.txt"]);
    }),
  );
});

const gitThatSays = (version: string) =>
  [
    `case "$*" in *" version") ${version}; exit;;`,
    `*--diff-merges=remerge*) echo "fatal: unknown value for --diff-merges: remerge" >&2; exit 128;; esac`,
    `exec "$realGit" "$@"`,
  ].join("\n");

const theGitHere = `exec "$realGit" "$@"`;
const aGitTooOld = gitThatSays("echo git version 2.35.8");

const merge = (folder: string, ...args: ReadonlyArray<string>) =>
  gitIn(folder, "merge", "--quiet", "--no-edit", ...args);

const mergeInConflict = (folder: string, theirs: string) => {
  assert.throws(() => merge(folder, theirs));
  assert.strictEqual(
    gitIn(folder, "rev-parse", "--verify", "MERGE_HEAD"),
    gitIn(folder, "rev-parse", "--verify", theirs),
  );
  assert.notStrictEqual(gitIn(folder, "ls-files", "--unmerged"), "");
};

for (const { git, which } of [
  { which: "the Git here", git: theGitHere },
  { which: "a Git too old to merge again", git: aGitTooOld },
]) {
  describe(`a merge of the upstream during a Turn, with ${which},`, () => {
    it.effect("leaves the files it brought out of the list where nothing was in conflict", () =>
      Effect.gen(function* () {
        const { folder, upstream } = yield* repositoryWithUpstream;
        commit(folder, { "before.txt": "mine\n" });

        const { turn } = yield* withGit(git, () =>
          turnIn(folder, () => {
            upstream.gets({ "b.txt": "theirs\n", "theirs.txt": "theirs\n" });
            commit(folder, { "mine.txt": "mine\n" });
            gitIn(folder, "pull", "--quiet", "--no-rebase", "--no-edit");
          }),
        );

        assert.notStrictEqual(gitIn(folder, "log", "--merges", "--format=%H"), "");
        assert.deepStrictEqual(listOf(turn), [["mine.txt", "new", 1, 0]]);
        assert.deepStrictEqual(totalsOf(turn), [1, 1, 0]);
      }),
    );

    for (const { resolved, to } of [
      { to: "a text of its own", resolved: "theirs and mine\n" },
      { to: "the upstream's side", resolved: "theirs\n" },
    ]) {
      it.effect(`lists a conflict resolved to ${to}, with the Turn's own edits`, () =>
        Effect.gen(function* () {
          const { folder, upstream } = yield* repositoryWithUpstream;
          commit(folder, { "b.txt": "mine\n" });

          const { turn } = yield* withGit(git, () =>
            turnIn(folder, () => {
              upstream.gets({ "b.txt": "theirs\n", "theirs.txt": "theirs\n" });
              gitIn(folder, "fetch", "--quiet");
              mergeInConflict(folder, "origin/main");
              commit(folder, { "b.txt": resolved });
              write(folder, { "c.txt": "see\n" });
            }),
          );

          assert.deepStrictEqual(listOf(turn), [
            ["b.txt", "changed", 1, 1],
            ["c.txt", "changed", 0, 1],
          ]);
          assert.deepStrictEqual(totalsOf(turn), [2, 1, 2]);
        }),
      );
    }

    it.effect("lists what the Turn wrote into it where nothing was in conflict", () =>
      Effect.gen(function* () {
        const { folder, upstream } = yield* repositoryWithUpstream;
        commit(folder, { "mine.txt": "mine\n" });

        const { turn } = yield* withGit(git, () =>
          turnIn(folder, () => {
            upstream.gets({ "b.txt": "theirs\n", "theirs.txt": "theirs\n" });
            gitIn(folder, "fetch", "--quiet");
            merge(folder, "--no-ff", "--no-commit", "origin/main");
            commit(folder, { "b.txt": "theirs and mine\n" });
          }),
        );

        assert.deepStrictEqual(pathsOf(turn), ["b.txt"]);
      }),
    );

    it.effect("lists a resolution of a Project in a subfolder by its path from there on", () =>
      Effect.gen(function* () {
        const { folder: top, upstream } = yield* repositoryWithUpstream;
        const folder = join(top, "app");
        gitIn(top, "config", "diff.relative", "true");
        commit(top, { "app/b.txt": "mine\n", "top/theirs.txt": "mine\n" });

        const { turn } = yield* withGit(git, () =>
          turnIn(folder, () => {
            upstream.gets({
              "app/b.txt": "theirs\n",
              "app/theirs.txt": "theirs\n",
              "top/theirs.txt": "theirs\n",
            });
            gitIn(top, "fetch", "--quiet");
            mergeInConflict(top, "origin/main");
            commit(top, { "app/b.txt": "both\n", "top/theirs.txt": "both\n" });
          }),
        );

        assert.deepStrictEqual(pathsOf(turn), ["b.txt"]);
      }),
    );

    it.effect("leaves out what it brought from a history that shares no commit", () =>
      Effect.gen(function* () {
        const { folder, upstream } = yield* repositoryWithUpstream;

        const { turn } = yield* withGit(git, () =>
          turnIn(folder, () => {
            upstream.getsABranch("fresh", { "theirs.txt": "theirs\n" }, { orphan: true });
            gitIn(folder, "fetch", "--quiet");
            merge(folder, "--allow-unrelated-histories", "origin/fresh");
            write(folder, { "n.txt": "new\n" });
          }),
        );

        assert.deepStrictEqual(pathsOf(turn), ["n.txt"]);
      }),
    );

    it.effect("of several branches at once leaves out what each of them brought", () =>
      Effect.gen(function* () {
        const { folder, upstream } = yield* repositoryWithUpstream;
        commit(folder, { "b.txt": "mine\n" });

        const { turn } = yield* withGit(git, () =>
          turnIn(folder, () => {
            upstream.getsABranch("first", { "first.txt": "theirs\n" });
            upstream.getsABranch("second", { "second.txt": "theirs\n" });
            gitIn(folder, "fetch", "--quiet");
            merge(folder, "--no-commit", "origin/first", "origin/second");
            commit(folder, { "c.txt": "mine\n" });
            upstream.gets({ "b.txt": "theirs\n" });
            gitIn(folder, "fetch", "--quiet");
            mergeInConflict(folder, "origin/main");
            commit(folder, { "b.txt": "both\n" });
          }),
        );

        assert.notStrictEqual(gitIn(folder, "log", "--min-parents=3", "--format=%H"), "");
        assert.deepStrictEqual(pathsOf(turn), ["b.txt", "c.txt"]);
      }),
    );
  });
}

const theGitHereMergesAgain = (() => {
  try {
    gitIn(process.cwd(), "log", "--max-count=0", "--diff-merges=remerge");
    return true;
  } catch {
    return false;
  }
})();

const mergingWith = (git: string) =>
  Effect.gen(function* () {
    const { folder, upstream } = yield* repositoryWithUpstream;
    const lines = Array.from({ length: 9 }, (_, at) => `${at}\n`).join("");
    commit(folder, { "a.txt": lines });
    gitIn(folder, "push", "--quiet");
    commit(folder, { "a.txt": `${lines}mine\n` });

    const { turn } = yield* withGit(git, () =>
      turnIn(folder, () => {
        upstream.gets({ "a.txt": `theirs\n${lines}`, "theirs.txt": "theirs\n" });
        gitIn(folder, "fetch", "--quiet");
        merge(folder, "origin/main");
      }),
    );
    return pathsOf(turn);
  });

describe("a file that both sides of a merge changed without a conflict", () => {
  for (const version of ["2.36.0", "2.54.0 (Apple Git-154)", "3.0.0"]) {
    it.effect.skipIf(!theGitHereMergesAgain)(
      `is not listed with Git ${version}, which can merge again`,
      () =>
        Effect.gen(function* () {
          const git = [
            `case "$*" in *" version") echo "git version ${version}"; exit;; esac`,
            theGitHere,
          ].join("\n");

          assert.deepStrictEqual(yield* mergingWith(git), []);
        }),
    );
  }

  for (const { says, what } of [
    { what: "is 2.35.8", says: "echo git version 2.35.8" },
    { what: "is 1.40.0", says: "echo git version 1.40.0" },
    { what: "is not told", says: "echo git" },
    { what: "fails to be read", says: "false" },
  ]) {
    it.effect(`is listed where the version of Git ${what}, and the files brought are not`, () =>
      Effect.gen(function* () {
        assert.deepStrictEqual(yield* mergingWith(gitThatSays(says)), ["a.txt"]);
      }),
    );
  }

  it.effect("is listed and the file brought is not where an old Git finds no common commit", () =>
    Effect.gen(function* () {
      const git = [
        `case "$*" in *" version") echo git version 2.35.8; exit;; *merge-base*) exit 128;; esac`,
        theGitHere,
      ].join("\n");

      assert.deepStrictEqual(yield* mergingWith(git), ["a.txt"]);
    }),
  );

  it.effect("is listed with every file the merge brought where Git fails to merge again", () =>
    Effect.gen(function* () {
      const git = [
        `case "$*" in *" version") echo git version 2.45.0; exit;; *--diff-merges=remerge*) exit 128;; esac`,
        theGitHere,
      ].join("\n");

      assert.deepStrictEqual(yield* mergingWith(git), ["a.txt", "theirs.txt"]);
    }),
  );
});

describe("a commit made here that a fetch brought back", () => {
  const madeIn = {
    "the Working Folder": (folder: string) => {
      commit(folder, { "mine.txt": "mine\n" });
      gitIn(folder, "push", "--quiet");
    },
    "the Working Folder and amended there": (folder: string) => {
      commit(folder, { "mine.txt": "mine\n" });
      gitIn(folder, "commit", "--quiet", "--amend", "--message", "Amended");
      gitIn(folder, "push", "--quiet");
    },
    "a worktree on a branch, which is gone since": (folder: string, worktree: string) => {
      gitIn(folder, "worktree", "add", "--quiet", "-b", "beside", worktree);
      commit(worktree, { "mine.txt": "mine\n" });
      gitIn(worktree, "push", "--quiet", "origin", "HEAD:main");
      gitIn(folder, "worktree", "remove", worktree);
    },
    "a worktree on no branch": (folder: string, worktree: string) => {
      gitIn(folder, "worktree", "add", "--quiet", "--detach", worktree);
      commit(worktree, { "mine.txt": "mine\n" });
      gitIn(worktree, "push", "--quiet", "origin", "HEAD:main");
    },
  };

  for (const [where, make] of Object.entries(madeIn)) {
    it.effect(`is listed, as it was made in ${where}`, () =>
      Effect.gen(function* () {
        const { folder, upstream } = yield* repositoryWithUpstream;
        const worktree = join(yield* throwawayFolder("dm-bench-snapshot-worktree-"), "linked");

        const { turn } = yield* turnIn(folder, () => {
          make(folder, worktree);
          upstream.gets({ "theirs.txt": "theirs\n" });
          pull(folder);
        });

        assert.deepStrictEqual(pathsOf(turn), ["mine.txt"]);
      }),
    );
  }

  for (const { kind, names } of [
    { kind: "remote-tracking ref", names: "refs/remotes" },
    { kind: "branch", names: "refs/heads" },
  ]) {
    it.effect(`is listed, and what came with it is not, where a ${kind}'s name is no UTF-8`, () =>
      Effect.gen(function* () {
        const { folder, upstream } = yield* repositoryWithUpstream;
        const worktree = join(yield* throwawayFolder("dm-bench-snapshot-worktree-"), "linked");
        const git = [
          `case "$*" in *for-each-ref*--contains*" ${names}") printf '${names}/\\377\\n'; exit 0;; esac`,
          `exec "$realGit" "$@"`,
        ].join("\n");

        const { turn } = yield* withGit(git, () =>
          Effect.scoped(
            turnIn(folder, () => {
              madeIn["a worktree on a branch, which is gone since"](folder, worktree);
              upstream.gets({ "theirs.txt": "theirs\n" });
              pull(folder);
            }),
          ),
        );

        assert.deepStrictEqual(pathsOf(turn), ["mine.txt"]);
      }),
    );
  }

  it.effect("is listed also where it was pushed and nothing else came with it", () =>
    Effect.gen(function* () {
      const { folder } = yield* repositoryWithUpstream;
      const worktree = join(yield* throwawayFolder("dm-bench-snapshot-worktree-"), "linked");

      const { turn } = yield* turnIn(folder, () => {
        madeIn["a worktree on a branch, which is gone since"](folder, worktree);
        gitIn(folder, "branch", "--quiet", "--delete", "--force", "beside");
        pull(folder);
      });

      assert.deepStrictEqual(pathsOf(turn), ["mine.txt"]);
    }),
  );

  for (const { does, looks } of [
    { does: "fails", looks: "exit 1" },
    { does: "does not end in a second", looks: "exec sleep 600" },
  ]) {
    it.effect(`is listed also where the first look at the log of \`HEAD\` ${does}`, () =>
      Effect.gen(function* () {
        const { folder, upstream } = yield* repositoryWithUpstream;
        const git = [
          `case " $* " in *--max-age=*" --max-count=512 "*) echo >> "$folder/called"; ${looks};; esac`,
          `exec "$realGit" "$@"`,
        ].join("\n");

        const turn = yield* withGit(git, (wrapper) =>
          Effect.gen(function* () {
            const { client, follower } = yield* turnIn(
              folder,
              () => {
                madeIn["the Working Folder"](folder);
                upstream.gets({ "theirs.txt": "theirs\n" });
                pull(folder);
              },
              { listed: false },
            );
            while (callsNotedIn(wrapper) === 0) {
              yield* client.DescribeHost();
            }
            yield* TestClock.adjust("1 second");
            yield* untilAfterSnapshot(follower);
            return lastTurn(follower.updates);
          }).pipe(Effect.scoped),
        );

        assert.deepStrictEqual(pathsOf(turn), ["mine.txt"]);
      }),
    );
  }
});

describe("the diff panel of a Turn during which a pull happened", () => {
  for (const { at, below } of [
    { at: "the repository's top", below: "" },
    { at: "a subfolder of the repository", below: "app" },
  ]) {
    it.effect(`gets the files of the Turn's list, with its totals, in a Project at ${at}`, () =>
      Effect.gen(function* () {
        const { folder: top, upstream } = yield* repositoryWithUpstream;
        const folder = join(top, below);
        commit(top, { [join(below, "both.txt")]: "one\n" });
        gitIn(top, "push", "--quiet");

        const { client, sessionId, turn } = yield* turnIn(folder, () => {
          upstream.gets({
            [join(below, "both.txt")]: "zero\none\n",
            [join(below, "theirs.txt")]: "theirs\n",
          });
          pull(top);
          commit(folder, { "mine.txt": "mine\n" });
          write(folder, { "both.txt": "zero\none\ntwo\n" });
        });
        const panel = yield* client.ChangesOfTurn({ sessionId, turnId: turn!.id });

        assert.deepStrictEqual(pathsOf(turn), ["both.txt", "mine.txt"]);
        assert.deepStrictEqual(pathsIn(panel).withLines, pathsOf(turn));
        assert.deepStrictEqual(panel.changes, turn?.changes);
      }),
    );
  }

  const pullThat = Effect.fnUntraced(function* (gitWhileListing: string) {
    const { folder, upstream } = yield* repositoryWithUpstream;
    return yield* withGit(gitWhileListing, () =>
      turnIn(folder, () => {
        upstream.gets({ "theirs.txt": "theirs\n" });
        pull(folder);
        write(folder, { "n.txt": "new\n" });
      }),
    );
  });

  it.effect("gets no pulled file either where Git's logs could not be read for the list", () =>
    Effect.gen(function* () {
      const { client, sessionId, turn } = yield* pullThat(
        `case "$*" in *--walk-reflogs*) exit 1;; esac\nexec "$realGit" "$@"`,
      );
      const panel = yield* client.ChangesOfTurn({ sessionId, turnId: turn!.id });

      assert.deepStrictEqual(pathsOf(turn), ["n.txt", "theirs.txt"]);
      assert.deepStrictEqual(pathsIn(panel), { listed: ["n.txt"], withLines: ["n.txt"] });
    }),
  );

  it.effect("gets every file, counted from its lines, while Git fails to count them", () =>
    Effect.gen(function* () {
      const { folder, upstream } = yield* repositoryWithUpstream;
      const { client, sessionId, turn } = yield* turnIn(folder, () => {
        upstream.gets({ "theirs.txt": "theirs\n" });
        pull(folder);
        write(folder, { "a.txt": "one\n2\nthree\nfour\n", "empty.txt": "", "bin.dat": "\0\n" });
        rmSync(join(folder, "c.txt"));
      });

      const panel = yield* withGit(
        `case "$*" in *--numstat*) exit 1;; esac\nexec "$realGit" "$@"`,
        () => client.ChangesOfTurn({ sessionId, turnId: turn!.id }),
      );

      const { added, fileCount, files, removed } = panel.changes;
      assert.deepStrictEqual(pathsOf(turn), ["a.txt", "bin.dat", "c.txt", "empty.txt"]);
      assert.deepStrictEqual(
        files.map(({ change, lines, path }) => [path, change, lines?.added, lines?.removed]),
        [
          ["a.txt", "changed", 2, 1],
          ["bin.dat", "new", undefined, undefined],
          ["c.txt", "deleted", 0, 2],
          ["empty.txt", "new", 0, 0],
          ["theirs.txt", "new", 1, 0],
        ],
      );
      assert.deepStrictEqual([fileCount, added, removed], [5, 3, 3]);
      assert.deepStrictEqual(
        panel.files.map(({ held, hunks, path }) => [
          path,
          held,
          hunks.flatMap(({ lines }) => lines.map(({ sign, text }) => `${sign}${text}`)),
        ]),
        [
          ["a.txt", "whole", [" one", "-two", "+2", " three", "+four"]],
          ["bin.dat", "binary", []],
          ["c.txt", "whole", ["-see", "-sea"]],
          ["empty.txt", "whole", []],
          ["theirs.txt", "whole", ["+theirs"]],
        ],
      );
    }),
  );

  for (const { calls, what } of [
    { what: "to list them", calls: "*--name-status*" },
    { what: "to count them and to print their lines", calls: `*--numstat* | *" -p "*` },
  ]) {
    it.effect(`is told that the changes are not available while Git fails ${what}`, () =>
      Effect.gen(function* () {
        const { client, sessionId, turn } = yield* pullThat(`exec "$realGit" "$@"`);
        const asking = client.ChangesOfTurn({ sessionId, turnId: turn!.id });

        const refused = yield* withGit(
          `case "$*" in ${calls}) exit 1;; esac\nexec "$realGit" "$@"`,
          () => Effect.flip(asking),
        );

        assert.deepStrictEqual(refused, new ChangesUnavailable({ turnId: turn!.id }));
        assert.deepStrictEqual(pathsIn(yield* asking).withLines, ["n.txt"]);
      }),
    );
  }
});

const branchWith = (folder: string, branch: string, files: Files, git = gitIn) => {
  gitIn(folder, "checkout", "--quiet", "-b", branch);
  commit(folder, files, git);
  gitIn(folder, "checkout", "--quiet", "main");
};

const goTo = (folder: string, branch: string) => gitIn(folder, "switch", "--quiet", branch);

describe("a change of branch during a Turn", () => {
  const repositoryWithAnotherBranch = Effect.gen(function* () {
    const folder = yield* repository(committed);
    branchWith(folder, "other", { "a.txt": "other\none\n", "other.txt": "other\n" });
    return folder;
  });

  it.effect("lists only the work done after landing there, with its lines", () =>
    Effect.gen(function* () {
      const folder = yield* repositoryWithAnotherBranch;

      const { client, sessionId, turn } = yield* turnIn(folder, () => {
        goTo(folder, "other");
        write(folder, { "a.txt": "other\none\nmine\n", "n.txt": "new\n" });
      });

      assert.deepStrictEqual(listOf(turn), [
        ["a.txt", "changed", 1, 0],
        ["n.txt", "new", 1, 0],
      ]);
      assert.deepStrictEqual(totalsOf(turn), [2, 2, 0]);
      const asking = client.ChangesOfTurn({ sessionId, turnId: turn!.id });
      const panel = yield* asking;
      const uncounted = yield* withGit(
        `case "$*" in *--numstat*) exit 1;; esac\nexec "$realGit" "$@"`,
        () => asking,
      );
      assert.deepStrictEqual(panel.changes, turn?.changes);
      assert.deepStrictEqual(uncounted, panel);
      assert.deepStrictEqual(
        panel.files.map(({ hunks }) =>
          hunks.flatMap(({ lines }) => lines.map(({ sign, text }) => `${sign}${text}`)),
        ),
        [[" other", " one", "+mine"], ["+new"]],
      );
    }),
  );

  it.effect("leaves out of the list what the Turn committed on the branch it left", () =>
    Effect.gen(function* () {
      const folder = yield* repositoryWithAnotherBranch;
      write(folder, { "b.txt": "draft\n", "draft.txt": "draft\n" });

      const { turn } = yield* turnIn(folder, () => {
        commit(folder, { "c.txt": "mine\n", "mine.txt": "mine\n" });
        goTo(folder, "other");
        commit(folder, { "after.txt": "mine\n" });
      });

      assert.deepStrictEqual(listOf(turn), [["after.txt", "new", 1, 0]]);
    }),
  );

  it.effect("lists nothing where the Turn did nothing else", () =>
    Effect.gen(function* () {
      const folder = yield* repositoryWithAnotherBranch;
      write(folder, { "draft.txt": "draft\n" });

      const { turn } = yield* turnIn(folder, () => goTo(folder, "other"));

      assert.deepStrictEqual(totalsOf(turn), [0, 0, 0]);
    }),
  );

  it.effect(
    "is replayed after an earlier one, and leaves out what was committed between the two",
    () =>
      Effect.gen(function* () {
        const folder = yield* repositoryWithAnotherBranch;
        branchWith(folder, "third", { "a.txt": "third\n", "third.txt": "third\n" });

        const { turn } = yield* turnIn(folder, () => {
          goTo(folder, "other");
          commit(folder, { "a.txt": "mine\n", "mine.txt": "mine\n" });
          goTo(folder, "third");
          write(folder, { "n.txt": "new\n" });
        });

        assert.deepStrictEqual(pathsOf(turn), ["n.txt"]);
      }),
  );

  it.effect("leaves out what was pulled after it too", () =>
    Effect.gen(function* () {
      const { folder, upstream } = yield* repositoryWithUpstream;
      gitIn(folder, "checkout", "--quiet", "-b", "other");
      commit(folder, { "b.txt": "other\n", "other.txt": "other\n" });

      const { turn } = yield* turnIn(folder, () => {
        goTo(folder, "main");
        upstream.gets({ "b.txt": "theirs\n", "theirs.txt": "theirs\n" });
        pull(folder);
        commit(folder, { "mine.txt": "mine\n" });
      });

      assert.deepStrictEqual(pathsOf(turn), ["mine.txt"]);
    }),
  );

  it.effect("in a Project in a subfolder is replayed for the files of that folder alone", () =>
    Effect.gen(function* () {
      const top = yield* repository({ "a.txt": "one\n" });
      const folder = join(top, "app");
      commit(top, { "app/a.txt": "one\n", "app/gone.txt": "gone\n" });
      branchWith(top, "other", { "a.txt": "other\n", "app/a.txt": "other\n", "app/o.txt": "o\n" });
      goTo(top, "other");
      gitIn(top, "rm", "--quiet", "app/gone.txt");
      gitIn(top, "commit", "--quiet", "--message", "Gone");
      goTo(top, "main");

      const { turn } = yield* turnIn(folder, () => {
        goTo(top, "other");
        write(folder, { "n.txt": "new\n" });
      });

      assert.deepStrictEqual(pathsOf(turn), ["n.txt"]);
    }),
  );

  it.effect("is replayed for names beyond ASCII, and for a folder that takes a file's place", () =>
    Effect.gen(function* () {
      const folder = yield* repository({ ...committed, 'ü\t"1".txt': "one\n" });
      gitIn(folder, "checkout", "--quiet", "-b", "other");
      rmSync(join(folder, "b.txt"));
      commit(folder, { 'ü\t"1".txt': "other\n", "b.txt/é.txt": "other\n" });
      goTo(folder, "main");

      const { turn } = yield* turnIn(folder, () => {
        goTo(folder, "other");
        write(folder, { "n.txt": "new\n" });
      });

      assert.deepStrictEqual(pathsOf(turn), ["n.txt"]);
    }),
  );

  for (const { change, what } of [
    {
      what: "points at another of its commits",
      change: (folder: string) => {
        commit(join(folder, "inner"), { "inner.txt": "two\n" });
        commit(folder, { "other.txt": "other\n" });
        gitIn(join(folder, "inner"), "checkout", "--quiet", "HEAD~1");
      },
    },
    {
      what: "does not have it",
      change: (folder: string) => {
        gitIn(folder, "rm", "--quiet", "--cached", "inner");
        gitIn(folder, "commit", "--quiet", "--message", "No submodule");
      },
    },
  ]) {
    it.effect(`leaves a submodule's own files where they were where the branch ${what}`, () =>
      Effect.gen(function* () {
        const inner = yield* repository({ "inner.txt": "one\n" });
        const folder = yield* repository(committed);
        gitIn(folder, "clone", "--quiet", inner, "inner");
        gitIn(folder, "-c", "advice.addEmbeddedRepo=false", "add", "inner");
        gitIn(folder, "commit", "--quiet", "--message", "A submodule");
        gitIn(folder, "checkout", "--quiet", "-b", "other");
        change(folder);
        goTo(folder, "main");

        const { turn } = yield* turnIn(folder, () => goTo(folder, "other"));

        assert.isTrue(existsSync(join(folder, "inner", "inner.txt")));
        assert.deepStrictEqual(listOf(turn), []);
      }),
    );
  }

  it.effect(
    "to a new branch on the same commit does not count, so that a pull before it is left out",
    () =>
      Effect.gen(function* () {
        const { folder, upstream } = yield* repositoryWithUpstream;
        branchWith(folder, "other", { "other.txt": "other\n" });
        goTo(folder, "other");

        const { turn } = yield* turnIn(folder, () => {
          goTo(folder, "main");
          upstream.gets({ "theirs.txt": "theirs\n" });
          pull(folder);
          gitIn(folder, "checkout", "--quiet", "-b", "fresh");
          write(folder, { "n.txt": "new\n" });
        });

        assert.deepStrictEqual(pathsOf(turn), ["n.txt"]);
      }),
  );

  it.effect("to one that holds the same files leaves out what was pulled before it", () =>
    Effect.gen(function* () {
      const { folder, upstream } = yield* repositoryWithUpstream;

      const { turn } = yield* turnIn(folder, () => {
        upstream.gets({ "theirs.txt": "theirs\n" });
        pull(folder);
        gitIn(folder, "branch", "same");
        gitIn(folder, "commit", "--quiet", "--allow-empty", "--message", "Nothing");
        goTo(folder, "same");
        write(folder, { "n.txt": "new\n" });
      });

      assert.deepStrictEqual(pathsOf(turn), ["n.txt"]);
    }),
  );

  it.effect("lists a commit made after landing there that is older than the Snapshot after", () =>
    Effect.gen(function* () {
      const folder = yield* repositoryWithAnotherBranch;
      const anHourAgo = Number(gitIn(folder, "log", "-1", "--format=%ct")) - 3600;
      const capturedAnHourAgo = [
        `case "$*" in *commit-tree*"Side: before"*)`,
        `  export GIT_COMMITTER_DATE="${anHourAgo} +0000";;`,
        `esac`,
        `exec "$realGit" "$@"`,
      ].join("\n");

      const { turn } = yield* withGit(capturedAnHourAgo, () =>
        Effect.scoped(
          turnIn(folder, () => {
            goTo(folder, "other");
            write(folder, { "mine.txt": "mine\n" });
            gitIn(folder, "add", "--all");
            const date = `${anHourAgo + 60} +0000`;
            gitWith({ GIT_COMMITTER_DATE: date })(folder, "commit", "--quiet", "--message", "Mine");
          }),
        ),
      );

      assert.deepStrictEqual(pathsOf(turn), ["mine.txt"]);
    }),
  );
});

const listedAfterChanging = (
  git: string,
  during: (folder: string, wrapper: string) => void = (folder) => goTo(folder, "other"),
) =>
  Effect.gen(function* () {
    const folder = yield* repository(committed);
    branchWith(folder, "other", { "other.txt": "other\n" }, gitYearsAgoIn);
    commit(folder, { "left.txt": "left\n" });
    branchWith(folder, "third", { "third.txt": "third\n" });
    const { turn } = yield* withGit(`${git}\nexec "$realGit" "$@"`, (wrapper) =>
      Effect.scoped(turnIn(folder, () => during(folder, wrapper))),
    );
    return pathsOf(turn);
  });

const logOf = (folder: string) => join(folder, ".git", "logs", "HEAD");
const newestIn = (folder: string) =>
  readFileSync(logOf(folder), "utf8").trimEnd().split("\n").at(-1) ?? "";

describe("a change of branch is not replayed, and what it left behind is listed", () => {
  const readingHeadsLog = `*"%gs --max-count=512 HEAD"*`;
  const comparingBranches = `*quotePath=true*diff-tree*`;
  const readingTheSnapshot = `*"--format=%T"*`;
  const printed = `"$realGit" "$@"`;

  for (const { calls, does, what } of [
    { what: "Git fails to read the log of `HEAD`", calls: readingHeadsLog, does: "false" },
    { what: "Git fails to compare the branches", calls: comparingBranches, does: "false" },
    {
      what: "a file of the branches is printed in another form",
      calls: comparingBranches,
      does: `${printed}; echo more`,
    },
    {
      what: "the Snapshot before is told with a name for its tree",
      calls: readingTheSnapshot,
      does: `${printed} | sed -E '1s/^[0-9a-f]+/main/'`,
    },
    {
      what: "the Snapshot before is told with what is no date",
      calls: readingTheSnapshot,
      does: `${printed} | perl -pe 's/\\0/\\0@/ if $. == 1'`,
    },
    {
      what: "more is told of the Snapshot before than was asked",
      calls: readingTheSnapshot,
      does: `${printed}; printf '\\0more'`,
    },
  ]) {
    it.effect(`where ${what}`, () =>
      Effect.gen(function* () {
        const listed = yield* listedAfterChanging(`case "$*" in ${calls}) ${does}; exit;; esac`);

        assert.deepStrictEqual(listed, ["left.txt"]);
      }),
    );
  }

  it.effect("where the branch changes once more as the Snapshot after is captured", () =>
    Effect.gen(function* () {
      const changingOnceMore = `case "$*" in ${readingHeadsLog})
        if [ -e "$folder/changes" ]; then rm "$folder/changes"; "$realGit" -C "$2" switch --quiet third; fi;;
      esac`;

      const listed = yield* listedAfterChanging(changingOnceMore, (folder, wrapper) => {
        goTo(folder, "other");
        writeFileSync(join(wrapper, "changes"), "");
      });

      assert.deepStrictEqual(listed, ["third.txt"]);
    }),
  );

  it.effect("where the log of `HEAD` holds another commit at the place it had come to", () =>
    Effect.gen(function* () {
      const listed = yield* listedAfterChanging("", (folder) => {
        const { length } = gitIn(folder, "rev-parse", "HEAD").trim();
        const third = gitIn(folder, "rev-parse", "third").trim();
        const kept = readFileSync(logOf(folder), "utf8").trimEnd().split("\n").slice(0, -1);
        const newest = newestIn(folder);
        const another = `${newest.slice(0, length + 1)}${third}${newest.slice(2 * length + 1)}`;
        writeFileSync(logOf(folder), `${[...kept, another].join("\n")}\n`);
        goTo(folder, "other");
      });

      assert.deepStrictEqual(listed, ["left.txt"]);
    }),
  );

  it.effect("where `HEAD` moved more than 512 times since in the second it had come to", () =>
    Effect.gen(function* () {
      const listed = yield* listedAfterChanging("", (folder) => {
        appendFileSync(logOf(folder), `${newestIn(folder)}\n`.repeat(600));
        goTo(folder, "other");
      });

      assert.deepStrictEqual(listed, ["left.txt"]);
    }),
  );
});

describe("the diff panel starts at the Snapshot before the Turn", () => {
  it.effect("where Git fails to tell the start on the branch landed on", () =>
    Effect.gen(function* () {
      const folder = yield* repository(committed);
      branchWith(folder, "other", { "other.txt": "other\n" }, gitYearsAgoIn);
      commit(folder, { "left.txt": "left\n" });
      const { client, sessionId, turn } = yield* turnIn(folder, () => {
        goTo(folder, "other");
        write(folder, { "n.txt": "new\n" });
      });

      const panel = yield* withGit(
        `case "$*" in *"^2^{commit}"*) exit 128;; esac\nexec "$realGit" "$@"`,
        () => client.ChangesOfTurn({ sessionId, turnId: turn!.id }),
      );

      assert.deepStrictEqual(pathsOf(turn), ["n.txt"]);
      assert.deepStrictEqual(pathsIn(panel), {
        listed: ["left.txt", "n.txt"],
        withLines: ["left.txt", "n.txt"],
      });
    }),
  );

  for (const { parents, what } of [
    { what: "no second parent", parents: ["HEAD"] },
    { what: "another commit as its second parent", parents: ["HEAD~1", "HEAD"] },
  ]) {
    it.effect(`where the second parent of the Snapshot after has ${what}`, () =>
      Effect.gen(function* () {
        const folder = yield* repository(committed);
        commit(folder, { "mine.txt": "mine\n" });
        const { client, sessionId, turn } = yield* turnIn(folder, () =>
          write(folder, { "n.txt": "new\n" }),
        );
        const after = commitOf(turn?.snapshots?.after ?? undefined);
        const asParents = parents.flatMap((parent) => ["-p", parent]);
        const args = ["commit-tree", ...asParents, "-m", "Another", "HEAD~1^{tree}"];
        const another = gitIn(folder, ...args).trim();
        gitIn(folder, "replace", "--graft", after, "HEAD", another);

        const panel = yield* client.ChangesOfTurn({ sessionId, turnId: turn!.id });

        assert.strictEqual(
          parentsOf(folder, turn?.snapshots?.after ?? undefined).split(" ")[1],
          another,
        );
        assert.deepStrictEqual(pathsIn(panel), { listed: ["n.txt"], withLines: ["n.txt"] });
      }),
    );
  }
});

describe("a reset during a Turn", () => {
  it.effect("backwards has what it removed in the Turn's list", () =>
    Effect.gen(function* () {
      const folder = yield* repository(committed);
      commit(folder, { "a.txt": "one\ntwo\nthree\nfour\n", "mine.txt": "mine\n" });

      const { turn } = yield* turnIn(folder, () => {
        gitIn(folder, "reset", "--quiet", "--hard", "HEAD~1");
      });

      assert.deepStrictEqual(listOf(turn), [
        ["a.txt", "changed", 0, 1],
        ["mine.txt", "deleted", 0, 1],
      ]);
    }),
  );

  it.effect(
    "backwards has what it removed in the list also where the branch changed after it",
    () =>
      Effect.gen(function* () {
        const folder = yield* repository(committed);
        gitIn(folder, "checkout", "--quiet", "-b", "other");
        commit(folder, { "other.txt": "other\n" });
        gitIn(folder, "checkout", "--quiet", "main");
        commit(folder, { "mine.txt": "mine\n" });

        const { turn } = yield* turnIn(folder, () => {
          gitIn(folder, "reset", "--quiet", "--hard", "HEAD~1");
          gitIn(folder, "switch", "--quiet", "other");
        });

        assert.deepStrictEqual(listOf(turn), [["mine.txt", "deleted", 0, 1]]);
      }),
  );

  it.effect("forwards to a fetched commit has nothing of that commit in the Turn's list", () =>
    Effect.gen(function* () {
      const { folder, upstream } = yield* repositoryWithUpstream;

      const { turn } = yield* turnIn(folder, () => {
        upstream.gets({ "a.txt": "theirs\n", "theirs.txt": "theirs\n" });
        gitIn(folder, "fetch", "--quiet");
        gitIn(folder, "reset", "--quiet", "--hard", "origin/main");
        write(folder, { "n.txt": "new\n" });
      });

      assert.deepStrictEqual(pathsOf(turn), ["n.txt"]);
    }),
  );
});

describe("every file is listed after a pull", () => {
  const pulling = Effect.fnUntraced(function* (after: (folder: string) => void = () => {}) {
    const { folder, upstream } = yield* repositoryWithUpstream;
    const { turn } = yield* turnIn(folder, () => {
      upstream.gets({ "theirs.txt": "theirs\n" });
      pull(folder);
      write(folder, { "n.txt": "new\n" });
      after(folder);
    });
    return turn;
  });

  for (const which of ["before", "after"]) {
    it.effect(`where the Snapshot ${which} the Turn holds no \`HEAD\`, and no more is asked`, () =>
      Effect.gen(function* () {
        const withoutItsParent = [
          `case "$*" in *commit-tree*"Side: ${which}"*)`,
          `  for arg do`,
          `    shift`,
          `    if [ "$arg" = -p ]; then skip=1; elif [ -n "$skip" ]; then skip=; else set -- "$@" "$arg"; fi`,
          `  done;;`,
          `*..* | *--name-only*) echo >> "$folder/called";;`,
          `esac`,
          `exec "$realGit" "$@"`,
        ].join("\n");

        const { asked, turn } = yield* withGit(withoutItsParent, (wrapper) =>
          Effect.map(Effect.scoped(pulling()), (ended) => ({
            asked: callsNotedIn(wrapper),
            turn: ended,
          })),
        );

        assert.deepStrictEqual(pathsOf(turn), ["n.txt", "theirs.txt"]);
        assert.strictEqual(asked, 0);
      }),
    );
  }

  const snapshots = `*"rev-list --no-walk"*`;
  const gained = `*"rev-list --parents"*`;
  const remoteLogs = `*--walk-reflogs*--ignore-missing*`;
  const everyHeadsLog = `*--walk-reflogs*--all*`;
  const printed = `"$realGit" "$@"`;
  for (const { calls, does, what } of [
    { what: "Git fails to read its logs", calls: `*--walk-reflogs*`, does: "false" },
    { what: "Git fails to list the refs", calls: `*for-each-ref*--contains*`, does: "false" },
    { what: "Git fails to list the commits `HEAD` gained", calls: gained, does: "false" },
    { what: "Git fails to compare files", calls: `*diff-tree*--name-only*`, does: "false" },
    {
      what: "a Snapshot is listed with what is no date",
      calls: snapshots,
      does: `${printed} | sed 's/^/+/'`,
    },
    {
      what: "another commit is listed for a Snapshot",
      calls: snapshots,
      does: `${printed} | sed -E 's/^([0-9]+) [0-9a-f]+/\\1 ${"0".repeat(40)}/'`,
    },
    {
      what: "a Snapshot is listed with more than ids",
      calls: snapshots,
      does: `${printed} | sed 's/$/ more/'`,
    },
    {
      what: "more is listed than the two Snapshots",
      calls: snapshots,
      does: `${printed}; echo more`,
    },
    {
      what: "a commit `HEAD` gained is listed with more than ids",
      calls: gained,
      does: `${printed} | sed 's/$/ more/'`,
    },
    {
      what: "a log's line holds no reason",
      calls: everyHeadsLog,
      does: `${printed}; printf '%040d\\0HEAD@{1}\\n' 0`,
    },
    {
      what: "a log's line holds more than a commit, its time and a reason",
      calls: remoteLogs,
      does: `${printed} | perl -pe 's/$/\\0more/'`,
    },
    {
      what: "a log's line names no commit",
      calls: everyHeadsLog,
      does: `${printed}; printf 'none\\0HEAD@{1}\\0commit: more\\n'`,
    },
    {
      what: "a log's line holds no time",
      calls: everyHeadsLog,
      does: `${printed}; printf '%040d\\0HEAD@{now}\\0commit: more\\n' 0`,
    },
  ]) {
    it.effect(`where ${what}`, () =>
      Effect.gen(function* () {
        const spoiling = `case "$*" in ${calls}) ${does}; exit;; esac\nexec "$realGit" "$@"`;

        const turn = yield* withGit(spoiling, () => Effect.scoped(pulling()));

        assert.deepStrictEqual(pathsOf(turn), ["n.txt", "theirs.txt"]);
      }),
    );
  }

  it.effect(
    "where the Project's folder, a subfolder of a repository, is gone as the list is made",
    () =>
      Effect.gen(function* () {
        const { folder: top, upstream } = yield* repositoryWithUpstream;
        const folder = join(top, "app");
        commit(top, { "app/a.txt": "one\n" });
        gitIn(top, "push", "--quiet");
        const removingTheFolder = [
          `case " $* " in *" update-ref "*"/after "*) "$realGit" "$@"; rm -rf "$2"; exit 0;; esac`,
          `exec "$realGit" "$@"`,
        ].join("\n");

        const turn = yield* withGit(removingTheFolder, () =>
          Effect.scoped(
            Effect.map(
              turnIn(folder, () => {
                upstream.gets({ "app/theirs.txt": "theirs\n" });
                pull(top);
              }),
              (ended) => ended.turn,
            ),
          ),
        );

        assert.isFalse(existsSync(folder));
        assert.deepStrictEqual(pathsOf(turn), ["theirs.txt"]);
      }),
  );

  it.effect("where no log is kept", () =>
    Effect.gen(function* () {
      const turn = yield* pulling((folder) => {
        rmSync(join(folder, ".git", "logs"), { recursive: true });
      });

      assert.deepStrictEqual(pathsOf(turn), ["n.txt", "theirs.txt"]);
    }),
  );
});
