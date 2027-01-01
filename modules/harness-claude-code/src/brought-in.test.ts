import { ChangesUnavailable } from "@dm-bench/core/shapes";
import type { Turn, TurnChangeLines } from "@dm-bench/core/shapes";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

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
import { gitIn, gitYearsAgoIn, throwawayFolder } from "./test-support/throwaway-folders.ts";

type Files = Readonly<Record<string, string>>;

const write = (folder: string, files: Files) => {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), content);
  }
};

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

  it.effect("keep what the Turn wrote into a merge of the upstream", () =>
    Effect.gen(function* () {
      const { folder, upstream } = yield* repositoryWithUpstream;
      commit(folder, { "mine.txt": "mine\n" });

      const { turn } = yield* turnIn(folder, () => {
        upstream.gets({ "b.txt": "theirs\n" });
        gitIn(folder, "fetch", "--quiet");
        gitIn(folder, "merge", "--quiet", "--no-ff", "--no-commit", "origin/main");
        commit(folder, { "b.txt": "theirs and mine\n" });
      });

      assert.include(pathsOf(turn) ?? [], "b.txt");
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
          `case " $* " in *" --max-count=512 "*) echo >> "$folder/called"; ${looks};; esac`,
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
      does: `${printed}; echo ${"0".repeat(40)}`,
    },
    {
      what: "a log's line holds more than a commit and a reason",
      calls: remoteLogs,
      does: `${printed} | perl -pe 's/$/\\0more/'`,
    },
    {
      what: "a log's line names no commit",
      calls: everyHeadsLog,
      does: `${printed}; printf 'none\\0commit: more\\n'`,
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
