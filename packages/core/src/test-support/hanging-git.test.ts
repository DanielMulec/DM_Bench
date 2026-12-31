import { assert, describe, it } from "@effect/vitest";
import { Cause, Effect, Exit, Fiber, Scope } from "effect";
import { TestClock } from "effect/testing";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { stat } from "node:fs/promises";
import { join } from "node:path";

import {
  repositoryWithAGitThatHangs,
  repositoryWithAGitThatStopsItsHost,
  untilTheGit,
} from "./hanging-git.ts";
import { throwawayDataFolder } from "./warm-streams.ts";

type Repository = Effect.Success<ReturnType<typeof repositoryWithAGitThatHangs>>;

// Above the largest process id of macOS and of Linux.
const idOfNoProcess = 2 ** 31 - 1;

/** The stand-in's `git status`, started as a Host does, in a process group of its own, and how it ends. */
const launched = ({ folder, gitProgram }: Pick<Repository, "folder" | "gitProgram">) =>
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

/** The watchers of this process, of which one that was closed goes a moment later. */
const watchers = () =>
  process.getActiveResourcesInfo().filter((resource) => resource === "FSEventWrap").length;

/** A read of the disk, for whose answer the event loop waits, and closes meanwhile what was closed. */
const aTurnOfTheEventLoop = Effect.promise(() => stat(process.cwd()));

const untilWatching = (count: number) =>
  Effect.gen(function* () {
    while (watchers() !== count) {
      yield* aTurnOfTheEventLoop;
    }
  }).pipe(Effect.timeout("10 seconds"), Effect.orDie, TestClock.withLive);

describe("the wait for something of the stand-in git", { timeout: 30_000 }, () => {
  for (const [how, end] of [
    [
      "what it waited for is there",
      (wrapper: string, waiting: Fiber.Fiber<void>) =>
        Effect.andThen(
          Effect.sync(() => writeFileSync(join(wrapper, "there"), "")),
          Fiber.join(waiting),
        ),
    ],
    [
      "it is interrupted",
      (_wrapper: string, waiting: Fiber.Fiber<void>) => Fiber.interrupt(waiting),
    ],
  ] as const) {
    it.effect(`watches the folder no more once ${how}`, () =>
      Effect.gen(function* () {
        const wrapper = yield* throwawayDataFolder;
        yield* untilWatching(0);
        const waiting = yield* Effect.forkChild(
          untilTheGit({ wrapper }, () => existsSync(join(wrapper, "there"))),
        );
        yield* untilWatching(1);

        yield* end(wrapper, waiting);

        yield* untilWatching(0);
        assert.strictEqual(watchers(), 0);
      }),
    );
  }

  it.effect("ends also where no change in the folder tells that it is there", () =>
    Effect.gen(function* () {
      const wrapper = yield* throwawayDataFolder;
      let isThere = false;
      const comesLater = Effect.sync(() => {
        isThere = true;
      }).pipe(Effect.delay("50 millis"), TestClock.withLive);

      yield* Effect.all([untilTheGit({ wrapper }, () => isThere), comesLater], {
        concurrency: "unbounded",
        discard: true,
      });

      assert.isTrue(isThere);
      assert.deepStrictEqual(readdirSync(wrapper), []);
    }),
  );
});

describe("the git that stops its Host", { timeout: 30_000 }, () => {
  it.effect("tells that the Host was not stopped where the signal reached no process", () =>
    Effect.gen(function* () {
      const repository = yield* repositoryWithAGitThatStopsItsHost("status", {
        last: 1,
        fails: true,
      });
      yield* repository.stopsAtTheLast(idOfNoProcess);
      const { ended } = yield* launched(repository);

      const waited = yield* Effect.exit(repository.untilTheHostStands);
      yield* howItEnds(ended);

      assert.isTrue(Exit.isFailure(waited));
      assert.include(
        Exit.isFailure(waited) ? Cause.pretty(waited.cause) : "",
        "The Host was not stopped",
      );
    }),
  );
});
