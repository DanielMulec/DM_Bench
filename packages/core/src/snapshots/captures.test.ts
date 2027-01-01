import { assert, describe, it } from "@effect/vitest";
import { Effect, Exit, Fiber, Layer, Option } from "effect";
import type { Duration } from "effect";
import { TestClock } from "effect/testing";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { NoSnapshot, SessionId, TurnId } from "../shapes.ts";
import { Snapshots } from "../snapshots.ts";
import {
  repositoryWithAGitThatHangs,
  standInGit,
  untilTheGit,
  withSearchPath,
} from "../test-support/hanging-git.ts";
import { throwawayDataFolder } from "../test-support/warm-streams.ts";

const noneBefore = new NoSnapshot({ reason: "failed" });

describe("the Snapshot before a Turn", () => {
  it.effect("is captured where reading the log of `HEAD` does not end in a second", () =>
    Effect.gen(function* () {
      const repository = yield* repositoryWithAGitThatHangs("--max-count=512 HEAD");
      yield* withSearchPath(repository.searchPath);
      const context = yield* Layer.build(Snapshots.layer(yield* throwawayDataFolder));
      const turn = {
        folder: repository.folder,
        sessionId: SessionId.make(randomUUID()),
        turnId: TurnId.make(randomUUID()),
      };
      yield* Effect.gen(function* () {
        const snapshots = yield* Snapshots;
        yield* repository.hangFromNowOn;
        const capturing = yield* Effect.forkChild(
          snapshots.captureFirst(turn, Effect.succeed(true)),
        );
        yield* untilTheGit(repository, repository.hangs);

        yield* TestClock.adjust("1 second");
        const outcome = Option.getOrUndefined(yield* Fiber.join(capturing));

        assert.strictEqual(outcome?._tag, "SnapshotTaken");
        assert.lengthOf(repository.refsWithCommits(), 1);
      }).pipe(Effect.provideContext(context));
    }),
  );
});

describe("the Snapshot after a Turn", () => {
  it.live("is told once its ref stands, and no later capture replaces it", () =>
    Effect.gen(function* () {
      const repository = yield* repositoryWithAGitThatHangs("never-run");
      const context = yield* Layer.build(Snapshots.layer(yield* throwawayDataFolder));
      const turn = {
        folder: repository.folder,
        sessionId: SessionId.make(randomUUID()),
        turnId: TurnId.make(randomUUID()),
      };
      yield* Effect.gen(function* () {
        const snapshots = yield* Snapshots;
        const capture = snapshots.captureSecond(
          turn,
          noneBefore,
          Effect.succeed(true),
          () => Effect.void,
        );
        const atFirst = yield* snapshots.secondStanding(turn);
        const taken = yield* capture;
        const refs = repository.refsWithCommits();
        writeFileSync(join(repository.folder, "later.txt"), "later\n");

        const again = yield* Effect.exit(capture);

        assert.isTrue(Option.isNone(atFirst));
        assert.isTrue(Option.isSome(taken));
        assert.isTrue(Exit.isFailure(again));
        assert.lengthOf(refs, 1);
        assert.deepStrictEqual(repository.refsWithCommits(), refs);
        assert.deepStrictEqual(yield* snapshots.secondStanding(turn), taken);
      }).pipe(Effect.provideContext(context));
    }),
  );

  it.live("is none in a folder that stands and whose repository is gone", () =>
    Effect.gen(function* () {
      const { folder } = yield* repositoryWithAGitThatHangs("never-run");
      const context = yield* Layer.build(Snapshots.layer(yield* throwawayDataFolder));
      const turn = {
        folder,
        sessionId: SessionId.make(randomUUID()),
        turnId: TurnId.make(randomUUID()),
      };
      yield* Effect.gen(function* () {
        const snapshots = yield* Snapshots;
        yield* snapshots.captureSecond(turn, noneBefore, Effect.succeed(true), () => Effect.void);
        rmSync(join(folder, ".git"), { recursive: true });

        assert.isTrue(Option.isNone(yield* snapshots.secondStanding(turn)));
      }).pipe(Effect.provideContext(context));
    }),
  );

  it.live("stays where a capture that comes to the same commit is refused", () =>
    Effect.gen(function* () {
      const git = yield* standInGit((wrapper) =>
        [
          `export GIT_AUTHOR_DATE="2026-01-01T00:00:00Z" GIT_COMMITTER_DATE="2026-01-01T00:00:00Z"`,
          `case " $* " in *" update-ref "*) echo "$*" >> "${wrapper}/updates";; esac`,
        ].join("\n"),
      );
      yield* withSearchPath(git.searchPath);
      const repository = yield* repositoryWithAGitThatHangs("never-run");
      const context = yield* Layer.build(Snapshots.layer(yield* throwawayDataFolder));
      const turn = {
        folder: repository.folder,
        sessionId: SessionId.make(randomUUID()),
        turnId: TurnId.make(randomUUID()),
      };
      yield* Effect.gen(function* () {
        const snapshots = yield* Snapshots;
        const capture = snapshots.captureSecond(
          turn,
          noneBefore,
          Effect.succeed(true),
          () => Effect.void,
        );
        yield* capture;
        const refs = repository.refsWithCommits();

        const again = yield* Effect.exit(capture);
        const updates = readFileSync(join(git.wrapper, "updates"), "utf8").split("\n").slice(0, -1);

        assert.isTrue(Exit.isFailure(again));
        assert.lengthOf(refs, 1);
        assert.deepStrictEqual(repository.refsWithCommits(), refs);
        assert.lengthOf(updates, 2);
        assert.strictEqual(updates[0], updates[1]);
      }).pipe(Effect.provideContext(context));
    }),
  );
});

describe("the removal of a deleted Session's Snapshots", () => {
  for (const [which, closedFor] of [
    ["the repository's folder", (repository: string) => repository],
    ["the repository's `.git`", (repository: string) => join(repository, ".git")],
  ] as const) {
    it.live(`fails while ${which} may not be entered, and goes through after that`, () =>
      Effect.gen(function* () {
        const { folder, refs } = yield* repositoryWithAGitThatHangs("never-run");
        const context = yield* Layer.build(Snapshots.layer(yield* throwawayDataFolder));
        const sessionId = SessionId.make(randomUUID());
        const turn = { folder, sessionId, turnId: TurnId.make(randomUUID()) };
        yield* Effect.gen(function* () {
          const snapshots = yield* Snapshots;
          yield* snapshots.captureSecond(turn, noneBefore, Effect.succeed(true), () => Effect.void);
          const captured = refs().length;
          const removal = snapshots.removeSnapshotsOf(folder, sessionId);

          const closed = closedFor(folder);
          chmodSync(closed, 0o000);
          const refused = yield* Effect.ensuring(
            Effect.exit(removal),
            Effect.sync(() => chmodSync(closed, 0o755)),
          );
          const left = refs().length;
          yield* removal;

          assert.isTrue(Exit.isFailure(refused));
          assert.deepStrictEqual([captured, left, refs().length], [1, 1, 0]);
        }).pipe(Effect.provideContext(context));
      }),
    );
  }
});

const listing = (bytes: number) =>
  `printf 'nested/\\000'; head -c ${bytes - 9} /dev/zero | tr '\\000' a; printf '\\000'`;

describe("the second staging beside a nested repository without a commit", () => {
  const withANestedRepository = Effect.fnUntraced(function* (at: string) {
    const repository = yield* repositoryWithAGitThatHangs(at);
    execFileSync("git", ["init", "--quiet", "nested"], {
      cwd: repository.folder,
      timeout: 10_000,
    });
    const context = yield* Layer.build(Snapshots.layer(yield* throwawayDataFolder));
    const turn = {
      folder: repository.folder,
      sessionId: SessionId.make(randomUUID()),
      turnId: TurnId.make(randomUUID()),
    };
    const capture = Effect.flatMap(Snapshots, (snapshots) =>
      snapshots.captureSecond(turn, noneBefore, Effect.succeed(true), () => Effect.void),
    ).pipe(Effect.provideContext(context));
    return { repository, capture };
  });

  for (const [what, at] of [
    ["the look for it", "--others"],
    ["the staging itself", "--ignore-errors"],
  ] as const) {
    const failureAfter = Effect.fnUntraced(function* (waited: Duration.Input, endsTheGit: boolean) {
      const { capture, repository } = yield* withANestedRepository(at);
      yield* withSearchPath(repository.searchPath);
      yield* repository.hangFromNowOn;
      const capturing = yield* Effect.forkScoped(Effect.flip(capture));
      yield* untilTheGit(repository, repository.hangs);
      yield* TestClock.adjust(waited);
      if (endsTheGit) {
        yield* repository.endTheHangingGit;
      }
      const failure = yield* Fiber.join(capturing);
      assert.deepStrictEqual(repository.refs(), []);
      return JSON.stringify(failure);
    });

    it.effect(`is given up after 5 seconds of ${what}, and the first failure stands`, () =>
      Effect.gen(function* () {
        const failure = yield* failureAfter("5 seconds", false);

        assert.include(failure, "does not have a commit checked out");
      }),
    );

    it.effect(`goes on short of 5 seconds of ${what}, and fails as that does`, () =>
      Effect.gen(function* () {
        const failure = yield* failureAfter("4900 millis", true);

        assert.include(failure, at);
        assert.notInclude(failure, "does not have a commit checked out");
      }),
    );
  }

  const triedWhereTheLookIs = Effect.fnUntraced(function* (look: (folder: string) => string) {
    const { capture, repository } = yield* withANestedRepository("never-run");
    const git = yield* standInGit((wrapper, realGit) =>
      [
        `case " $* " in`,
        `  *" --others "*) ${look(repository.folder)}; exit;;`,
        `  *" --ignore-errors "*) touch "${wrapper}/tried";;`,
        `esac`,
      ]
        .join("\n")
        .replace("realGit", `"${realGit}"`),
    );
    yield* withSearchPath(git.searchPath);
    const ended = yield* Effect.result(capture);
    return {
      failure: ended._tag === "Failure" ? JSON.stringify(ended.failure) : null,
      tried: existsSync(join(git.wrapper, "tried")),
    };
  });

  it.live("is tried where Git lists 16 MB of untracked files, and not past a byte more", () =>
    Effect.gen(function* () {
      const atTheLimit = yield* triedWhereTheLookIs(() => listing(16 * 1024 * 1024));
      const pastIt = yield* triedWhereTheLookIs(() => listing(16 * 1024 * 1024 + 1));

      assert.deepStrictEqual(atTheLimit, { failure: null, tried: true });
      assert.isFalse(pastIt.tried);
      assert.include(pastIt.failure, "does not have a commit checked out");
    }),
  );

  it.live(
    "is not tried where a nested `.git` cannot be looked at, and the first failure stands",
    () =>
      Effect.gen(function* () {
        const { failure, tried } = yield* triedWhereTheLookIs(
          (folder) =>
            `realGit "$@"; rm -rf "${folder}/nested/.git"; ln -s .git "${folder}/nested/.git"`,
        );

        assert.isFalse(tried);
        assert.include(failure, "does not have a commit checked out");
      }),
  );
});
