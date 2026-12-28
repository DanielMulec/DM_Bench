import { Clock, Deferred, Duration, Effect, Fiber, Option, Semaphore, Stream } from "effect";
import type { Scope } from "effect";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";

import type { HarnessAdapter } from "./harness-contract.ts";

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

/** How long the shell is given to answer; then its process group is killed. */
export const loginShellLimit = Duration.seconds(5);

const takenWhereMissing = ["LANG", "LC_ALL", "LC_CTYPE", "SSH_AUTH_SOCK"] as const;

type Answer = ReadonlyMap<string, string>;

type Outcome =
  | { readonly _tag: "Answered"; readonly answer: Answer }
  | { readonly _tag: "Failed"; readonly reason: string };

const failed = (reason: string): Outcome => ({ _tag: "Failed", reason });

const outputLimit = 1024 * 1024;
const endsAtMostAfterItsKill = Duration.seconds(1);
const errorOutputKept = 2000;

const markersOf = (id: string) => ({
  start: `__DM_BENCH_LOGIN_SHELL_START_${id}__`,
  end: `__DM_BENCH_LOGIN_SHELL_END_${id}__`,
});

const answerBetween = (output: string, markers: ReturnType<typeof markersOf>): Answer | null => {
  const start = output.indexOf(`${markers.start}\n`);
  const end = start === -1 ? -1 : output.indexOf(`\n${markers.end}`, start);
  if (end === -1) {
    return null;
  }
  const wanted = new Set<string>(["PATH", ...takenWhereMissing]);
  const answer = new Map<string, string>();
  for (const entry of output.slice(start + markers.start.length + 1, end).split("\0")) {
    const name = entry.slice(0, Math.max(entry.indexOf("="), 0));
    if (wanted.has(name)) {
      answer.set(name, entry.slice(name.length + 1));
    }
  }
  return answer;
};

const outcomeOf = (
  code: number | null,
  signal: NodeJS.Signals | null,
  printed: string | null,
  markers: ReturnType<typeof markersOf>,
): Outcome => {
  if (printed === null) {
    return failed(`it printed more than ${outputLimit} bytes`);
  }
  if (code !== 0) {
    return failed(signal === null ? `it ended with code ${code}` : `it was ended by ${signal}`);
  }
  const answer = answerBetween(printed, markers);
  if (answer === null) {
    return failed("it printed no answer between the markers");
  }
  return answer.has("PATH") ? { _tag: "Answered", answer } : failed("its answer holds no PATH");
};

const endGroup = (pid: number | undefined) => {
  if (pid === undefined) {
    return;
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    return;
  }
};

const runShell = (program: string): Effect.Effect<Outcome> =>
  Effect.callback<Outcome>((resume) => {
    const markers = markersOf(randomUUID().replaceAll("-", ""));
    const command = `printf '\\n%s\\n' '${markers.start}'; /usr/bin/env -0; printf '\\n%s\\n' '${markers.end}'`;
    let answered = false;
    const answer = (outcome: Outcome) => {
      if (!answered) {
        answered = true;
        resume(Effect.succeed(outcome));
      }
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(program, ["-ilc", command], {
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      answer(failed(error instanceof Error ? error.message : String(error)));
      return;
    }
    const exited = new Promise<void>((settled) => {
      child.once("exit", () => settled());
      child.once("error", () => settled());
    });
    const out: Array<Buffer> = [];
    let printed = 0;
    let errors = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      printed += chunk.length;
      out.push(chunk);
      if (printed > outputLimit) {
        endGroup(child.pid);
      }
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      errors = `${errors}${chunk.toString()}`.slice(-errorOutputKept);
    });
    child.once("error", (error) => answer(failed(error.message)));
    child.once("close", (code, signal) => {
      const outcome = outcomeOf(
        code,
        signal,
        printed > outputLimit ? null : Buffer.concat(out).toString("utf8"),
        markers,
      );
      const said = errors.trim();
      answer(
        outcome._tag === "Failed" && said.length > 0
          ? failed(`${outcome.reason}: ${said}`)
          : outcome,
      );
    });
    return Effect.suspend(() => {
      endGroup(child.pid);
      return child.exitCode === null && child.signalCode === null
        ? Effect.timeoutOption(
            Effect.promise(() => exited),
            endsAtMostAfterItsKill,
          )
        : Effect.void;
    });
  });

const foldersOf = (path: string | undefined): ReadonlyArray<string> =>
  (path ?? "").split(delimiter).filter((folder) => folder.length > 0);

const setPath = (folders: ReadonlyArray<string>) => {
  process.env["PATH"] = [...new Set(folders)].join(delimiter);
};

const isFolder = (path: string): boolean => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

const takeAnswer = (answer: Answer) =>
  Effect.sync(() => {
    setPath([...foldersOf(answer.get("PATH")), ...foldersOf(process.env["PATH"])]);
    for (const name of takenWhereMissing) {
      const value = answer.get(name);
      if (value !== undefined && (process.env[name] ?? "").length === 0) {
        process.env[name] = value;
      }
    }
  });

const fallBack = (shell: LoginShell) =>
  Effect.sync(() => {
    const added = shell.fallbackFolders.filter(isFolder);
    setPath([...foldersOf(process.env["PATH"]), ...added]);
    return added;
  });

const captureInto = (shell: LoginShell): Effect.Effect<void> =>
  Effect.gen(function* () {
    const began = yield* Clock.currentTimeMillis;
    const outcome = yield* Effect.timeoutOption(runShell(shell.program), loginShellLimit);
    const milliseconds = (yield* Clock.currentTimeMillis) - began;
    const done = Option.getOrUndefined(outcome);
    if (done?._tag === "Answered") {
      yield* takeAnswer(done.answer);
      return yield* Effect.logInfo(
        `The login shell ${shell.program} answered in ${milliseconds} ms.`,
      );
    }
    const added = yield* fallBack(shell);
    const goingOn = `the Host goes on with its own PATH${added.length === 0 ? "" : ` and ${added.join(", ")}`}.`;
    yield* Effect.logWarning(
      done === undefined
        ? `The login shell ${shell.program} gave no answer within ${Duration.format(loginShellLimit)}; ${goingOn}`
        : `The login shell ${shell.program} failed, as ${done.reason}; ${goingOn}`,
    );
  });

/** The Host's environment as the user's login shell gave it, for the Harness to start with. */
export interface ShellEnvironment {
  /** Ends once the first capture has, at once after it; the capture's limit bounds the wait. */
  readonly ready: Effect.Effect<void>;
  /** Runs one fresh capture, or joins the one running, and ends once its answer is taken. */
  readonly searchAgain: Effect.Effect<void>;
}

/** Starts the first capture in the background, in the scope, whose close ends every capture. */
export const startShellEnvironment = Effect.fnUntraced(function* (
  shell: LoginShell,
): Effect.fn.Return<ShellEnvironment, never, Scope.Scope> {
  const scope = yield* Effect.scope;
  const first = yield* Effect.forkScoped(captureInto(shell));
  const ready = Effect.asVoid(Fiber.await(first));
  const lock = yield* Semaphore.make(1);
  let fresh: Deferred.Deferred<void> | undefined;
  const startFresh = Effect.gen(function* () {
    const done = yield* Deferred.make<void>();
    fresh = done;
    const over = Effect.andThen(
      Effect.sync(() => {
        if (fresh === done) {
          fresh = undefined;
        }
      }),
      Deferred.succeed(done, undefined),
    );
    yield* Effect.forkIn(Effect.ensuring(captureInto(shell), over), scope);
    return done;
  });
  const joined = lock.withPermit(
    Effect.suspend(() => (fresh === undefined ? startFresh : Effect.succeed(fresh))),
  );
  return { ready, searchAgain: Effect.andThen(ready, Effect.flatMap(joined, Deferred.await)) };
});

/** The adapter, starting its Harness only once the environment is ready. */
export const startingWhenReady = (
  adapter: HarnessAdapter,
  environment: ShellEnvironment,
): HarnessAdapter => {
  const { ready } = environment;
  const { makeTitle } = adapter;
  return {
    ...adapter,
    askDeclarations: (folder) => Effect.andThen(ready, () => adapter.askDeclarations(folder)),
    runTurn: (start, inputs) =>
      Stream.unwrap(Effect.map(ready, () => adapter.runTurn(start, inputs))),
    ...(makeTitle === undefined
      ? null
      : { makeTitle: (asked) => Effect.andThen(ready, () => makeTitle(asked)) }),
  };
};
