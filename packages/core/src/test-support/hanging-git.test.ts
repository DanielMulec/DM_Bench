import { assert, describe, it } from "@effect/vitest";
import { Effect, Exit, Scope } from "effect";
import { TestClock } from "effect/testing";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";

import { repositoryWithAGitThatHangs, untilTheGit } from "./hanging-git.ts";

type Repository = Effect.Success<ReturnType<typeof repositoryWithAGitThatHangs>>;

/** The stand-in's `git status`, started as a Host does, in a process group of its own, and how it ends. */
const launched = ({ folder, gitProgram }: Repository) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const child = spawn(gitProgram, ["status"], { cwd: folder, detached: true, stdio: "ignore" });
      return { child, ended: once(child, "close") };
    }),
    ({ child }) => Effect.sync(() => void child.kill("SIGKILL")),
  );

const howItEnds = (ended: Promise<ReadonlyArray<unknown>>) =>
  Effect.promise(() => ended).pipe(Effect.timeout("10 seconds"), Effect.orDie, TestClock.withLive);

const runs = (id: number | undefined) =>
  execFileSync("/bin/ps", ["-A", "-o", "pid="], { encoding: "utf8", timeout: 10_000 })
    .split("\n")
    .some((line) => Number(line) === id);

describe("the git that hangs", { timeout: 30_000 }, () => {
  it.effect("is ended by the end of its scope once it hangs", () =>
    Effect.gen(function* () {
      const scope = yield* Scope.make();
      const repository = yield* Scope.provide(repositoryWithAGitThatHangs("status"), scope);
      yield* repository.hangFromNowOn;
      const { child, ended } = yield* launched(repository);
      yield* untilTheGit(repository, repository.hangs);
      const ranBefore = runs(child.pid);

      yield* Scope.close(scope, Exit.void);

      assert.isTrue(ranBefore);
      assert.deepStrictEqual(yield* howItEnds(ended), [null, "SIGKILL"]);
    }),
  );

  for (const [what, end] of [
    [
      "ended meanwhile",
      ({ endTheHangingGit }: Repository) => Effect.as(endTheHangingGit, undefined),
    ],
    [
      "whose folder the end of its scope removed meanwhile",
      (_repository: Repository, scope: Scope.Closeable) => Scope.close(scope, Exit.void),
    ],
  ] as const) {
    it.effect(`never hangs where it was being launched and was ${what}`, () =>
      Effect.gen(function* () {
        const scope = yield* Effect.acquireRelease(Scope.make(), (made) =>
          Scope.close(made, Exit.void),
        );
        const repository = yield* Scope.provide(repositoryWithAGitThatHangs("status"), scope);
        yield* repository.hangFromNowOn;
        const launch = yield* repository.holdEachRightBeforeItsClaim;
        const { child, ended } = yield* launched(repository);
        yield* untilTheGit(repository, launch.reached);
        const ranAtItsLaunch = runs(child.pid);

        yield* end(repository, scope);
        yield* launch.letGo;
        const [, signal] = yield* howItEnds(ended);

        assert.isTrue(ranAtItsLaunch);
        assert.isNull(signal);
        assert.isFalse(runs(child.pid));
      }),
    );
  }

  it.effect("counts as ended where it has ended by itself before", () =>
    Effect.gen(function* () {
      const repository = yield* repositoryWithAGitThatHangs("status");
      yield* repository.hangFromNowOn;
      const { child, ended } = yield* launched(repository);
      yield* untilTheGit(repository, repository.hangs);
      child.kill("SIGKILL");
      yield* howItEnds(ended);

      const ending = yield* Effect.exit(repository.endTheHangingGit);

      assert.isTrue(Exit.isSuccess(ending));
    }),
  );
});
