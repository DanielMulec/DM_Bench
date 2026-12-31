import { Clock, Effect, Option, Schema } from "effect";
import { TestClock } from "effect/testing";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
  watch,
} from "node:fs";
import { join } from "node:path";

import { throwawayDataFolder } from "./warm-streams.ts";

const fixtureCommandMillis = 10_000;

// `kill` takes 0 and negative numbers as process groups, and 1 is the system's first process
// (https://man7.org/linux/man-pages/man2/kill.2.html).
const ProcessIdWritten = Schema.NumberFromString.check(Schema.isInt(), Schema.isGreaterThan(1));

const processIdIn = (file: string): number | undefined =>
  existsSync(file)
    ? Option.getOrUndefined(
        Schema.decodeOption(ProcessIdWritten)(readFileSync(file, "utf8").trim()),
      )
    : undefined;

// `ps` ends with 1 where it found no process (https://man7.org/linux/man-pages/man1/ps.1p.html).
const commandOf = (id: number): string => {
  try {
    return execFileSync("/bin/ps", ["-p", String(id), "-o", "args="], {
      encoding: "utf8",
      timeout: fixtureCommandMillis,
    }).trim();
  } catch (error) {
    if (error instanceof Error && "status" in error && error.status === 1) {
      return "";
    }
    throw error;
  }
};

const hasCode = (error: unknown, code: string) =>
  error instanceof Error && "code" in error && error.code === code;

const killUnlessEnded = (id: number) => {
  try {
    process.kill(id, "SIGKILL");
  } catch (error) {
    if (!hasCode(error, "ESRCH")) {
      throw error;
    }
  }
};

const endProcess = Effect.fnUntraced(function* (
  id: number,
  isTheGit: (command: string) => boolean,
) {
  if (!isTheGit(commandOf(id))) {
    return;
  }
  killUnlessEnded(id);
  const givenUpAt = (yield* Clock.currentTimeMillis) + 5000;
  while (isTheGit(commandOf(id))) {
    if ((yield* Clock.currentTimeMillis) > givenUpAt) {
      return yield* Effect.die(new Error(`The git that hangs, process ${id}, did not end.`));
    }
  }
}, TestClock.withLive);

const repositoryWithAGit = Effect.fnUntraced(function* (
  scriptBeforeTheRealGit: (folder: string) => string,
) {
  const folder = realpathSync(yield* throwawayDataFolder);
  const wrapper = realpathSync(yield* throwawayDataFolder);
  const git = (...args: ReadonlyArray<string>) =>
    execFileSync("git", args, { cwd: folder, encoding: "utf8", timeout: fixtureCommandMillis });
  git("init", "--quiet");
  writeFileSync(join(folder, "a.txt"), "one\n");
  git("add", ".");
  const [name, email] = ["user.name=Someone", "user.email=someone@example.com"];
  git("-c", name, "-c", email, "commit", "--quiet", "--no-verify", "-m", "First");
  const realGit = execFileSync("which", ["git"], {
    encoding: "utf8",
    timeout: fixtureCommandMillis,
  }).trim();
  const gitProgram = join(wrapper, "git");
  writeFileSync(
    gitProgram,
    `#!/bin/sh\n${scriptBeforeTheRealGit(wrapper)}\nexec "${realGit}" "$@"\n`,
  );
  chmodSync(gitProgram, 0o755);
  return {
    folder,
    wrapper,
    gitProgram,
    refsWithCommits: () =>
      git("for-each-ref", "--format=%(refname) %(objectname)", "refs/dm-bench/")
        .split("\n")
        .filter((line) => line !== ""),
    searchPath: `${wrapper}:${process.env["PATH"] ?? ""}`,
  };
});

/** Waits, in real time and asking no Host, until something of the stand-in `git` in `wrapper` is there. */
export const untilTheGit = ({ wrapper }: { readonly wrapper: string }, there: () => boolean) =>
  Effect.callback<void>((resume) => {
    const look = () => {
      if (there()) {
        resume(Effect.void);
      }
    };
    const watching = watch(wrapper, look);
    look();
    return Effect.sync(() => watching.close());
  }).pipe(Effect.timeout("20 seconds"), Effect.orDie, TestClock.withLive);

const filesIn = (wrapper: string) => ({
  told: join(wrapper, "hang"),
  claim: join(wrapper, "claim"),
  heldAtLaunch: join(wrapper, "held"),
  launching: join(wrapper, "launching"),
});

/**
 * A repository of a commit, and a `git` first on `searchPath` that hangs at `at`, once, when told to. A
 * killed Host leaves it running: `endTheHangingGit` ends it, as the end of the scope does, and none
 * hangs after that, also one just being launched, as the first of the two to make `claim` wins.
 */
export const repositoryWithAGitThatHangs = Effect.fnUntraced(function* (at: string) {
  const aLengthNoOtherSleepHas = `600.${process.pid}`;
  const hanging = `sleep ${aLengthNoOtherSleepHas}`;
  const repository = yield* repositoryWithAGit((wrapper) => {
    const { claim, heldAtLaunch, launching, told } = filesIn(wrapper);
    return [
      `case " $* " in *" ${at} "*)`,
      `  if [ -e "${told}" ]; then`,
      `    if [ -e "${heldAtLaunch}" ]; then`,
      `      touch "${launching}"; while [ -e "${heldAtLaunch}" ]; do sleep 0.01; done`,
      `    fi`,
      `    echo $$ > "${claim}.$$"; if ln "${claim}.$$" "${claim}"; then exec ${hanging}; fi`,
      `  fi;;`,
      `esac 2> /dev/null`,
    ].join("\n");
  });
  const { claim, heldAtLaunch, launching, told } = filesIn(repository.wrapper);
  const isTheGit = (command: string) =>
    command === hanging || command.includes(repository.gitProgram);
  const claimedByAGit = () => {
    try {
      writeFileSync(claim, "ended", { flag: "wx" });
      return undefined;
    } catch (error) {
      if (!hasCode(error, "EEXIST")) {
        throw error;
      }
      return processIdIn(claim);
    }
  };
  const endTheHangingGit = Effect.suspend(() => {
    rmSync(told, { force: true });
    const id = claimedByAGit();
    return id === undefined ? Effect.void : endProcess(id, isTheGit);
  });
  yield* Effect.addFinalizer(() => endTheHangingGit);
  return {
    ...repository,
    refs: () => repository.refsWithCommits().map((line) => line.split(" ")[0]),
    hangFromNowOn: Effect.sync(() => writeFileSync(told, "")),
    hangs: () => processIdIn(claim) !== undefined,
    holdEachRightBeforeItsClaim: Effect.sync(() => {
      writeFileSync(heldAtLaunch, "");
      return {
        reached: () => existsSync(launching),
        letGo: Effect.sync(() => rmSync(heldAtLaunch, { force: true })),
      };
    }),
    endTheHangingGit,
  };
});

/**
 * As `repositoryWithAGitThatHangs`, one whose `git` fails each time at `at`, and has the process that
 * ran it, a Host's of the test's own, stand still with `SIGSTOP` right before the `last` failure.
 */
export const repositoryWithAGitThatFails = Effect.fnUntraced(function* (at: string, last: number) {
  const repository = yield* repositoryWithAGit((wrapper) =>
    [
      `case " $* " in *" ${at} "*)`,
      `  echo >> "${wrapper}/called"`,
      `  if [ "$(wc -l < "${wrapper}/called")" -eq ${last} ]; then`,
      `    kill -STOP $PPID; touch "${wrapper}/stopped"`,
      `  fi`,
      `  exit 1;;`,
      `esac`,
    ].join("\n"),
  );
  return {
    ...repository,
    hasStoppedItsHost: () => existsSync(join(repository.wrapper, "stopped")),
  };
});
