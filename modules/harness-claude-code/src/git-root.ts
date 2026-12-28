import { Effect, Option } from "effect";
import { execFile } from "node:child_process";
import { realpath } from "node:fs/promises";
import { sep } from "node:path";

// Git takes a repository from these ahead of the folder it runs in
// (https://git-scm.com/docs/git#_environment_variables).
const gitEnvironment = (): NodeJS.ProcessEnv => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_"))),
  GIT_TERMINAL_PROMPT: "0",
  LC_ALL: "C",
});

const gitRunsAtMostMillis = 5000;

const git = (folder: string, args: ReadonlyArray<string>): Effect.Effect<Option.Option<string>> =>
  Effect.tryPromise({
    try: (signal) =>
      new Promise<string>((done, failed) => {
        execFile(
          "git",
          ["-C", folder, "-c", "core.fsmonitor=false", ...args],
          { env: gitEnvironment(), signal, timeout: gitRunsAtMostMillis, encoding: "utf8" },
          (error, printed) => {
            if (error === null) {
              done(printed);
            } else {
              failed(error);
            }
          },
        );
      }),
    catch: () => undefined,
  }).pipe(Effect.option);

/** The path with its links resolved, or none when there is nothing at it. */
export const realPathOf = (path: string): Effect.Effect<Option.Option<string>> =>
  Effect.tryPromise({ try: () => realpath(path), catch: () => undefined }).pipe(Effect.option);

/** Whether the folder is `root` or lies inside it, both with their links resolved. */
export const holds = (root: string, folder: string): boolean =>
  folder === root || folder.startsWith(root.endsWith(sep) ? root : `${root}${sep}`);

const worktreesListed = (printed: string): ReadonlyArray<string> =>
  printed
    .split("\0")
    .flatMap((field) => (field.startsWith("worktree ") ? [field.slice("worktree ".length)] : []));

/**
 * The root of the main checkout of the repository the folder is in, with its links resolved:
 * only when that checkout holds the folder, or lists the folder's checkout among its worktrees,
 * so that a `.git` pointer forged inside the folder cannot name another repository.
 */
export const gitRootOf = (folder: string): Effect.Effect<Option.Option<string>> =>
  Effect.gen(function* () {
    const top = yield* git(folder, ["rev-parse", "--show-toplevel"]);
    const listed = yield* git(folder, ["worktree", "list", "--porcelain", "-z"]);
    const real = yield* realPathOf(folder);
    if (Option.isNone(top) || Option.isNone(listed) || Option.isNone(real)) {
      return Option.none();
    }
    const worktrees = yield* Effect.forEach(worktreesListed(listed.value), realPathOf);
    const main = worktrees[0];
    const ownCheckout = yield* realPathOf(top.value.replace(/\n$/, ""));
    if (main === undefined || Option.isNone(main) || Option.isNone(ownCheckout)) {
      return Option.none();
    }
    const listsIt = worktrees.some(
      (worktree) => Option.isSome(worktree) && worktree.value === ownCheckout.value,
    );
    return holds(main.value, real.value) || listsIt ? main : Option.none();
  });
