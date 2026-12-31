import { Clock, Effect, Option, Schema } from "effect";
import { TestClock } from "effect/testing";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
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

const commandOf = (id: number): string => {
  try {
    return execFileSync("/bin/ps", ["-p", String(id), "-o", "args="], {
      encoding: "utf8",
      timeout: fixtureCommandMillis,
    }).trim();
  } catch {
    return "";
  }
};

const endProcess = Effect.fnUntraced(function* (
  id: number,
  isTheGit: (command: string) => boolean,
) {
  if (!isTheGit(commandOf(id))) {
    return;
  }
  process.kill(id, "SIGKILL");
  const givenUpAt = (yield* Clock.currentTimeMillis) + 5000;
  while (isTheGit(commandOf(id))) {
    if ((yield* Clock.currentTimeMillis) > givenUpAt) {
      return yield* Effect.die(new Error(`The git that hangs, process ${id}, did not end.`));
    }
  }
}, TestClock.withLive);

/**
 * A repository of a commit, and a `git` first on `searchPath` that hangs at `at` once told to. A killed
 * Host leaves it running: `endTheHangingGit` ends it, as the end of the scope does.
 */
export const repositoryWithAGitThatHangs = Effect.fnUntraced(function* (at: string) {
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
  const [told, launched] = [join(wrapper, "hang"), join(wrapper, "pid")];
  const aLengthNoOtherSleepHas = `600.${process.pid}`;
  const hanging = `sleep ${aLengthNoOtherSleepHas}`;
  const isTheGit = (command: string) =>
    command === hanging || command.includes(join(wrapper, "git"));
  writeFileSync(
    join(wrapper, "git"),
    `#!/bin/sh
case " $* " in *" ${at} "*)
  if [ -e "${told}" ]; then echo $$ > "${launched}.part"; mv "${launched}.part" "${launched}"; exec ${hanging}; fi;;
esac
exec "${realGit}" "$@"
`,
  );
  chmodSync(join(wrapper, "git"), 0o755);
  const endTheHangingGit = Effect.suspend(() => {
    rmSync(told, { force: true });
    const id = processIdIn(launched);
    return id === undefined ? Effect.void : endProcess(id, isTheGit);
  });
  yield* Effect.addFinalizer(() => endTheHangingGit);
  return {
    folder,
    refs: () =>
      git("for-each-ref", "--format=%(refname)", "refs/dm-bench/")
        .split("\n")
        .filter((ref) => ref !== ""),
    searchPath: `${wrapper}:${process.env["PATH"] ?? ""}`,
    hangFromNowOn: Effect.sync(() => writeFileSync(told, "")),
    hangs: () => processIdIn(launched) !== undefined,
    endTheHangingGit,
  };
});
