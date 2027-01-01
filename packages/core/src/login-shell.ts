import { Clock, Duration, Effect, Fiber, Semaphore } from "effect";
import type { Scope } from "effect";
import { statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

import type { AdapterHost, EnvironmentMark } from "./harness-contract.ts";
import { runLoginShell } from "./login-shell/shell-run.ts";
import type { Answer, Outcome } from "./login-shell/shell-run.ts";
import { mergedPath, segmentsOf } from "./login-shell/start-environment.ts";

/** The user's shell, which the Host asks for its environment as a login and interactive shell. */
export interface LoginShell {
  readonly program: string;
  /** Added after the Host's own `PATH` when the shell gives no answer, each only if it exists. */
  readonly fallbackFolders: ReadonlyArray<string>;
}

/** `$SHELL`, else the system's own login shell, with the folders tools are installed in. */
export const usersLoginShell = (): LoginShell => {
  const named = process.env["SHELL"] ?? "";
  return {
    program: named.length > 0 ? named : process.platform === "darwin" ? "/bin/zsh" : "/bin/bash",
    fallbackFolders: ["/opt/homebrew/bin", "/usr/local/bin", join(homedir(), ".local", "bin")],
  };
};

const loginShellLimit = Duration.seconds(5);

const renewedAfter = Duration.seconds(10);

// Orca's baseline shell variables, merged with `PATH` into the Host even when the
// login-shell-environment setting is off (ADR 0036).
const takenWhereMissing = ["LANG", "LC_ALL", "LC_CTYPE", "SSH_AUTH_SOCK"] as const;

const isFolder = (path: string): boolean => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

const takeAnswer = (answer: Answer) => {
  process.env["PATH"] = mergedPath(answer.get("PATH"), process.env["PATH"]);
  for (const name of takenWhereMissing) {
    const value = answer.get(name);
    if (value !== undefined && process.env[name] === undefined) {
      process.env[name] = value;
    }
  }
};

const fallBack = (shell: LoginShell): ReadonlyArray<string> => {
  const path = process.env["PATH"];
  const present = new Set(segmentsOf(path));
  const added = [...new Set(shell.fallbackFolders)].filter(
    (folder) => !present.has(folder) && isFolder(folder),
  );
  if (added.length > 0) {
    process.env["PATH"] = [...(path === undefined ? [] : [path]), ...added].join(delimiter);
  }
  return added;
};

const logged = (
  shell: LoginShell,
  outcome: Outcome | undefined,
  milliseconds: number,
): Effect.Effect<void> => {
  if (outcome?._tag === "Answered") {
    return Effect.logInfo(`The login shell ${shell.program} answered in ${milliseconds} ms.`);
  }
  return Effect.logWarning(
    outcome === undefined
      ? `The login shell ${shell.program} gave no answer within ${Duration.format(loginShellLimit)}.`
      : `The login shell ${shell.program} failed, as ${outcome.reason}.`,
  );
};

interface Capture {
  readonly number: number;
  readonly fiber: Fiber.Fiber<void>;
}

interface EndedCapture {
  readonly number: number;
  readonly begunAt: number;
  readonly answered: boolean;
}

export interface ShellEnvironment extends Pick<
  AdapterHost,
  "environmentMark" | "refreshEnvironment"
> {
  /** The wait for the first capture's end, which its limit bounds, or null once it has ended. */
  readonly readyWait: () => Effect.Effect<void> | null;
  /**
   * The login shell's last good answer, or undefined with none yet. It waits for the first capture
   * alone, and begins another in the background once the newest is `renewedAfter` old.
   */
  readonly lastAnswer: Effect.Effect<Answer | undefined>;
}

export const startShellEnvironment = Effect.fnUntraced(function* (
  shell: LoginShell,
): Effect.fn.Return<ShellEnvironment, never, Scope.Scope> {
  const scope = yield* Effect.scope;
  const lock = yield* Semaphore.make(1);
  const pathAtStart = process.env["PATH"];
  let begun = 0;
  let newest: Capture | undefined;
  let newestEnded: EndedCapture | undefined;
  let lastGood: Answer | undefined;
  const capture = (number: number) =>
    Effect.gen(function* () {
      const begunAt = yield* Clock.currentTimeMillis;
      const outcome = yield* runLoginShell(
        shell.program,
        { ...process.env, PATH: pathAtStart },
        loginShellLimit,
        scope,
      );
      const milliseconds = (yield* Clock.currentTimeMillis) - begunAt;
      yield* lock.withPermit(
        Effect.suspend(() => {
          if (newestEnded !== undefined && number < newestEnded.number) {
            return Effect.logInfo(
              `The login shell ${shell.program} ended after a newer capture, which stays.`,
            );
          }
          newestEnded = { number, begunAt, answered: outcome?._tag === "Answered" };
          if (outcome?._tag === "Answered") {
            lastGood = outcome.answer;
          }
          return logged(shell, outcome, milliseconds);
        }),
      );
    });
  const intoTheHost = lock.withPermit(
    Effect.suspend(() => {
      if (newestEnded?.answered === true && lastGood !== undefined) {
        takeAnswer(lastGood);
        return Effect.void;
      }
      const added = fallBack(shell);
      return added.length === 0
        ? Effect.void
        : Effect.logWarning(`The Host's own PATH goes on with ${added.join(", ")} added.`);
    }),
  );
  const begin = (afterwards: Effect.Effect<void> = Effect.void) =>
    Effect.uninterruptible(
      Effect.gen(function* () {
        begun += 1;
        const number = begun;
        const fiber = yield* Effect.forkIn(Effect.andThen(capture(number), afterwards), scope);
        newest = { number, fiber };
        return fiber;
      }),
    );
  const first = yield* begin(intoTheHost);
  const ready = Effect.asVoid(Fiber.await(first));
  const joined = (since: EnvironmentMark) =>
    lock.withPermit(
      Effect.uninterruptible(
        Effect.suspend(() => {
          if (newestEnded !== undefined && newestEnded.number > since.capturesBegun) {
            return Effect.undefined;
          }
          return newest !== undefined && newest.number > since.capturesBegun
            ? Effect.succeed(newest.fiber)
            : begin();
        }),
      ),
    );
  const renewOnceOld = lock.withPermit(
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis;
      if (
        newestEnded?.number === begun &&
        now - newestEnded.begunAt >= Duration.toMillis(renewedAfter)
      ) {
        yield* begin();
      }
    }),
  );
  return {
    readyWait: () => (first.pollUnsafe() === undefined ? ready : null),
    environmentMark: () => ({ capturesBegun: begun }),
    refreshEnvironment: (since) =>
      ready.pipe(
        Effect.andThen(joined(since)),
        Effect.flatMap((fiber) =>
          fiber === undefined ? Effect.void : Effect.asVoid(Fiber.await(fiber)),
        ),
        Effect.andThen(intoTheHost),
      ),
    lastAnswer: ready.pipe(
      Effect.andThen(renewOnceOld),
      Effect.andThen(Effect.sync(() => lastGood)),
    ),
  };
});
