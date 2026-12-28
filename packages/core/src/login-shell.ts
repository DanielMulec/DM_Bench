import { Clock, Deferred, Duration, Effect, Fiber, Queue, Semaphore, Stream } from "effect";
import type { Cause, Scope } from "effect";
import { statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

import type {
  AdapterHost,
  EnvironmentMark,
  HarnessAdapter,
  StreamInput,
} from "./harness-contract.ts";
import { runLoginShell, takenWhereMissing } from "./login-shell/shell-run.ts";
import type { Answer, Outcome } from "./login-shell/shell-run.ts";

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

const segmentsOf = (path: string | undefined): ReadonlyArray<string> =>
  path === undefined || path === "" ? [] : path.split(delimiter);

const isFolder = (path: string): boolean => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

const takeAnswer = (answer: Answer) => {
  process.env["PATH"] = [
    ...new Set([...segmentsOf(answer.get("PATH")), ...segmentsOf(process.env["PATH"])]),
  ].join(delimiter);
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
    process.env["PATH"] = [...(path === undefined || path === "" ? [] : [path]), ...added].join(
      delimiter,
    );
  }
  return added;
};

const outcomeLogged = (
  shell: LoginShell,
  outcome: Outcome | undefined,
  milliseconds: number,
  newest: boolean,
): Effect.Effect<void> => {
  if (outcome?._tag === "Answered") {
    if (newest) {
      takeAnswer(outcome.answer);
    }
    return Effect.logInfo(
      `The login shell ${shell.program} answered in ${milliseconds} ms${newest ? "" : ", after a newer answer, which stays"}.`,
    );
  }
  const added = fallBack(shell);
  const goingOn = `the Host goes on with its own PATH${added.length === 0 ? "" : ` and ${added.join(", ")}`}.`;
  return Effect.logWarning(
    outcome === undefined
      ? `The login shell ${shell.program} gave no answer within ${Duration.format(loginShellLimit)}; ${goingOn}`
      : `The login shell ${shell.program} failed, as ${outcome.reason}; ${goingOn}`,
  );
};

interface Capture {
  readonly begun: number;
  readonly fiber: Fiber.Fiber<void>;
}

/** The Host's environment as the user's login shell gave it, for the Harness to start with. */
export interface ShellEnvironment extends AdapterHost {
  /** Ends once the first capture has, at once after it; the capture's limit bounds the wait. */
  readonly ready: Effect.Effect<void>;
}

/** Starts the first capture in the background, in the scope, whose close ends every capture. */
export const startShellEnvironment = Effect.fnUntraced(function* (
  shell: LoginShell,
): Effect.fn.Return<ShellEnvironment, never, Scope.Scope> {
  const scope = yield* Effect.scope;
  let begun = 0;
  let newestEnded = 0;
  let newestTaken = 0;
  let running: Capture | undefined;
  const capture = (number: number) =>
    Effect.gen(function* () {
      const began = yield* Clock.currentTimeMillis;
      const outcome = yield* runLoginShell(shell.program, loginShellLimit, scope);
      const milliseconds = (yield* Clock.currentTimeMillis) - began;
      const newest = number > newestTaken;
      if (outcome?._tag === "Answered" && newest) {
        newestTaken = number;
      }
      yield* outcomeLogged(shell, outcome, milliseconds, newest);
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          newestEnded = Math.max(newestEnded, number);
        }),
      ),
    );
  const begin = Effect.uninterruptible(
    Effect.gen(function* () {
      begun += 1;
      const fiber = yield* Effect.forkIn(capture(begun), scope);
      running = { begun, fiber };
      return fiber;
    }),
  );
  const first = yield* begin;
  const ready = Effect.asVoid(Fiber.await(first));
  const lock = yield* Semaphore.make(1);
  const joined = (since: EnvironmentMark) =>
    lock.withPermit(
      Effect.uninterruptible(
        Effect.suspend(() => {
          if (newestEnded > since.capturesBegun) {
            return Effect.undefined;
          }
          return running !== undefined && running.begun > since.capturesBegun
            ? Effect.succeed(running.fiber)
            : begin;
        }),
      ),
    );
  return {
    ready,
    environmentMark: Effect.sync(() => ({ capturesBegun: begun })),
    refreshEnvironment: (since) =>
      Effect.andThen(
        ready,
        Effect.flatMap(joined(since), (fiber) =>
          fiber === undefined ? Effect.void : Effect.asVoid(Fiber.await(fiber)),
        ),
      ),
  };
});

const stoppedBeforeItStarted = {
  _tag: "TurnEnded",
  reason: "interrupted",
  message: null,
  stopReason: null,
  usage: null,
} as const;

const turnWhenReady =
  (adapter: HarnessAdapter, ready: Effect.Effect<void>): HarnessAdapter["runTurn"] =>
  (start, inputs) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const held = yield* Queue.unbounded<StreamInput, Cause.Done>();
        const stopped = yield* Deferred.make<void>();
        yield* inputs.pipe(
          Stream.runForEach((input) =>
            Effect.andThen(
              Queue.offer(held, input),
              input._tag === "StopTurn" ? Deferred.succeed(stopped, undefined) : Effect.void,
            ),
          ),
          Effect.ensuring(Queue.end(held)),
          Effect.forkScoped,
        );
        const readyFirst = yield* Effect.raceFirst(
          Effect.as(ready, true),
          Effect.as(Deferred.await(stopped), false),
        );
        return readyFirst
          ? adapter.runTurn(start, Stream.fromQueue(held))
          : Stream.make(stoppedBeforeItStarted);
      }),
    );

/** A Turn stopped before the environment is ready ends as interrupted; its Harness never starts. */
export const startingWhenReady = (
  adapter: HarnessAdapter,
  environment: ShellEnvironment,
): HarnessAdapter => {
  const { ready } = environment;
  const { makeTitle } = adapter;
  return {
    ...adapter,
    askDeclarations: (folder) => Effect.andThen(ready, () => adapter.askDeclarations(folder)),
    runTurn: turnWhenReady(adapter, ready),
    ...(makeTitle === undefined
      ? null
      : { makeTitle: (asked) => Effect.andThen(ready, () => makeTitle(asked)) }),
  };
};
