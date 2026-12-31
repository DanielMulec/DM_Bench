import { Clock, Deferred, Effect, Option, Schedule, Schema } from "effect";
import { TestClock } from "effect/testing";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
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
const toldOf = (id: number, what: "args" | "state"): string => {
  try {
    return execFileSync("/bin/ps", ["-p", String(id), "-o", `${what}=`], {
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

// A process that ended stays as a zombie, `Z`, until the one that started it takes its end, which one
// stopped by a signal, `T`, does not (https://man7.org/linux/man-pages/man1/ps.1.html).
const hasEnded = (id: number) => /^(?:Z|$)/u.test(toldOf(id, "state"));
const isStopped = (id: number) => toldOf(id, "state").startsWith("T");

const untilItIsSo = Effect.fnUntraced(function* (isSo: () => boolean, otherwise: string) {
  const givenUpAt = (yield* Clock.currentTimeMillis) + 5000;
  while (!isSo()) {
    if ((yield* Clock.currentTimeMillis) > givenUpAt) {
      return yield* Effect.die(new Error(otherwise));
    }
  }
}, TestClock.withLive);

const endProcess = Effect.fnUntraced(function* (
  id: number,
  isTheGit: (command: string) => boolean,
) {
  if (!isTheGit(toldOf(id, "args"))) {
    return;
  }
  killUnlessEnded(id);
  yield* untilItIsSo(
    () => !isTheGit(toldOf(id, "args")),
    `The git that hangs, process ${id}, did not end.`,
  );
});

/** A `git` first on `searchPath` that runs the script and then, unless that ended it, the real one. */
export const standInGit = Effect.fnUntraced(function* (
  scriptBeforeTheRealGit: (folder: string, realGit: string) => string,
) {
  const wrapper = realpathSync(yield* throwawayDataFolder);
  const realGit = execFileSync("which", ["git"], {
    encoding: "utf8",
    timeout: fixtureCommandMillis,
  }).trim();
  const gitProgram = join(wrapper, "git");
  writeFileSync(
    gitProgram,
    `#!/bin/sh\n${scriptBeforeTheRealGit(wrapper, realGit)}\nexec "${realGit}" "$@"\n`,
  );
  chmodSync(gitProgram, 0o755);
  return { wrapper, gitProgram, searchPath: `${wrapper}:${process.env["PATH"] ?? ""}` };
});

/** Has the Hosts of this process find programs on the search path until the scope ends. */
export const withSearchPath = (searchPath: string) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const before = process.env["PATH"];
      process.env["PATH"] = searchPath;
      return before;
    }),
    (before) =>
      Effect.sync(() => {
        process.env["PATH"] = before;
      }),
  );

const repositoryWithAGit = Effect.fnUntraced(function* (
  scriptBeforeTheRealGit: Parameters<typeof standInGit>[0],
) {
  const folder = join(realpathSync(yield* throwawayDataFolder), "repository");
  mkdirSync(folder);
  const git = (...args: ReadonlyArray<string>) =>
    execFileSync("git", args, { cwd: folder, encoding: "utf8", timeout: fixtureCommandMillis });
  git("init", "--quiet");
  writeFileSync(join(folder, "a.txt"), "one\n");
  git("add", ".");
  const [name, email] = ["user.name=Someone", "user.email=someone@example.com"];
  git("-c", name, "-c", email, "commit", "--quiet", "--no-verify", "-m", "First");
  return {
    ...(yield* standInGit(scriptBeforeTheRealGit)),
    folder,
    refsWithCommits: () =>
      git("for-each-ref", "--format=%(refname) %(objectname)", "refs/dm-bench/")
        .split("\n")
        .filter((line) => line !== ""),
  };
});

/** Waits, in real time and asking no Host, until something of the stand-in `git` in `wrapper` is there. */
export const untilTheGit = ({ wrapper }: { readonly wrapper: string }, there: () => boolean) =>
  Effect.suspend(() => {
    const isThere = Deferred.makeUnsafe<void>();
    const look = () => {
      if (there()) {
        Deferred.doneUnsafe(isThere, Effect.void);
      }
    };
    const lookAgain = Effect.repeat(Effect.sync(look), Schedule.spaced("20 millis"));
    return Effect.acquireUseRelease(
      Effect.sync(() => watch(wrapper, look)),
      () => Effect.raceFirst(Deferred.await(isThere), Effect.asVoid(lookAgain)),
      (watching) => Effect.sync(() => watching.close()),
    );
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

const filesAtTheLast = (wrapper: string) => ({
  host: join(wrapper, "host"),
  refused: join(wrapper, "refused"),
  stopped: join(wrapper, "stopped"),
});

/**
 * As `repositoryWithAGitThatHangs`, one whose `git` fails at each `at`, a shell pattern, until the
 * `last`: that one, which `fails` or not, has the Host named by `stopsAtTheLast` stand still with
 * `SIGSTOP` and then ends, of which the Host learns nothing. `untilTheHostStands` waits for both.
 */
export const repositoryWithAGitThatStopsItsHost = Effect.fnUntraced(function* (
  at: string,
  { fails, last }: { readonly last: number; readonly fails: boolean },
) {
  const repository = yield* repositoryWithAGit((wrapper, realGit) => {
    const { host, refused, stopped } = filesAtTheLast(wrapper);
    return [
      `case " $* " in *" ${at} "*)`,
      `  echo >> "${wrapper}/called"`,
      `  if [ "$(wc -l < "${wrapper}/called")" -ne ${last} ]; then exit 1; fi`,
      `  ${fails ? "false" : `"${realGit}" "$@"`}; ends=$?`,
      `  if kill -STOP "$(cat "${host}")" 2> "${refused}.told"; then`,
      `    echo $$ > "${stopped}.told"; mv "${stopped}.told" "${stopped}"`,
      `  else mv "${refused}.told" "${refused}"; fi`,
      `  exit $ends;;`,
      `esac`,
    ].join("\n");
  });
  const { host, refused, stopped } = filesAtTheLast(repository.wrapper);
  return {
    ...repository,
    stopsAtTheLast: (processId: number) =>
      Effect.sync(() => writeFileSync(host, String(processId))),
    untilTheHostStands: Effect.gen(function* () {
      yield* untilTheGit(repository, () => existsSync(stopped) || existsSync(refused));
      const [theHost, theGit] = [processIdIn(host), processIdIn(stopped)];
      if (theHost === undefined || theGit === undefined) {
        const why = readFileSync(refused, "utf8").trim();
        return yield* Effect.die(new Error(`The Host was not stopped: ${why}`));
      }
      return yield* untilItIsSo(
        () => isStopped(theHost) && hasEnded(theGit),
        `The Host, process ${theHost}, does not stand still, or its git ${theGit} did not end.`,
      );
    }),
  };
});
