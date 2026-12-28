import { Duration, Effect, Option } from "effect";
import { spawn } from "node:child_process";
import { realpath } from "node:fs/promises";
import { basename, dirname, resolve, sep } from "node:path";

// Git takes a repository from these ahead of the folder it runs in
// (https://git-scm.com/docs/git#_environment_variables).
const gitEnvironment = (): NodeJS.ProcessEnv => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_"))),
  GIT_TERMINAL_PROMPT: "0",
  LC_ALL: "C",
});

const gitLimit = Duration.seconds(5);
const printedAtMost = 1024 * 1024;

const killGroup = (pid: number | undefined) => {
  if (pid === undefined) {
    return;
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    return;
  }
};

const gitPrinted = (args: ReadonlyArray<string>): Effect.Effect<Option.Option<string>> =>
  Effect.callback<string, undefined>((resume) => {
    const child = spawn("git", ["-c", "core.fsmonitor=false", ...args], {
      env: gitEnvironment(),
      detached: true,
      stdio: ["ignore", "pipe", "ignore"],
    });
    let settled = false;
    const settle = (answer: Effect.Effect<string, undefined>) => {
      if (!settled) {
        settled = true;
        resume(answer);
      }
    };
    const printed: Array<Buffer> = [];
    let bytes = 0;
    child.stdout.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > printedAtMost) {
        killGroup(child.pid);
        settle(Effect.fail(undefined));
        return;
      }
      printed.push(chunk);
    });
    child.once("error", () => settle(Effect.fail(undefined)));
    child.once("close", (code) =>
      settle(
        code === 0
          ? Effect.succeed(Buffer.concat(printed).toString("utf8"))
          : Effect.fail(undefined),
      ),
    );
    return Effect.sync(() => killGroup(child.pid));
  }).pipe(
    Effect.timeoutOption(gitLimit),
    Effect.orElseSucceed(() => Option.none<string>()),
  );

export const realPathOf = (path: string): Effect.Effect<Option.Option<string>> =>
  Effect.tryPromise({ try: () => realpath(path), catch: () => undefined }).pipe(Effect.option);

export const isInside = (root: string, folder: string): boolean =>
  folder === root || folder.startsWith(root.endsWith(sep) ? root : `${root}${sep}`);

const worktreesListed = (printed: string): ReadonlyArray<string> =>
  printed
    .split("\0")
    .flatMap((field) => (field.startsWith("worktree ") ? [field.slice("worktree ".length)] : []));

const realPaths = (paths: ReadonlyArray<string>) =>
  Effect.map(Effect.forEach(paths, realPathOf), Option.all);

// A main checkout whose Git folder lies elsewhere names its own folder in `core.worktree`
// (https://git-scm.com/docs/git-config#Documentation/git-config.txt-coreworktree).
const mainCheckoutOf = (commonDir: string) =>
  Effect.gen(function* () {
    const named = yield* gitPrinted([
      "config",
      "--null",
      "--file",
      `${commonDir}${sep}config`,
      "core.worktree",
    ]);
    if (Option.isSome(named) && named.value.endsWith("\0")) {
      return yield* realPathOf(resolve(commonDir, named.value.slice(0, -1)));
    }
    return Option.some(basename(commonDir) === ".git" ? dirname(commonDir) : commonDir);
  });

const isListedWorktree = (folder: string, checkout: string) =>
  Effect.gen(function* () {
    const listed = yield* gitPrinted(["-C", folder, "worktree", "list", "--porcelain", "-z"]);
    const worktrees = yield* Effect.forEach(
      Option.match(listed, { onNone: () => [], onSome: worktreesListed }),
      realPathOf,
    );
    return worktrees.some((worktree) => Option.isSome(worktree) && worktree.value === checkout);
  });

/**
 * The Git root of a folder, with links resolved: its checkout's root, and for a linked worktree
 * the main checkout's, only when its checkout holds it and is listed as a worktree there, so that
 * a `.git` pointer forged inside the folder cannot name another repository.
 */
export const gitRootOf = (folder: string): Effect.Effect<Option.Option<string>> =>
  Effect.gen(function* () {
    const printed = yield* gitPrinted([
      "-C",
      folder,
      "rev-parse",
      "--path-format=absolute",
      "--show-toplevel",
      "--git-dir",
      "--git-common-dir",
    ]);
    const lines = Option.map(printed, (text) => text.split("\n").slice(0, 3));
    if (Option.isNone(lines) || lines.value.length !== 3) {
      return Option.none();
    }
    const found = yield* realPaths([folder, ...lines.value]);
    if (Option.isNone(found)) {
      return Option.none();
    }
    const [real = "", checkout = "", gitDir = "", commonDir = ""] = found.value;
    if (!isInside(checkout, real)) {
      return Option.none();
    }
    if (gitDir === commonDir) {
      return Option.some(checkout);
    }
    return (yield* isListedWorktree(folder, checkout))
      ? yield* mainCheckoutOf(commonDir)
      : Option.none();
  });
