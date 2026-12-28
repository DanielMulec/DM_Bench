import { Duration, Effect, Exit, Option } from "effect";
import type { Scope } from "effect";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";

export const takenWhereMissing = ["LANG", "LC_ALL", "LC_CTYPE", "SSH_AUTH_SOCK"] as const;

const wanted: ReadonlyArray<string> = ["PATH", ...takenWhereMissing];

/** The shell's `PATH` and whichever of `takenWhereMissing` it has set. */
export type Answer = ReadonlyMap<string, string>;

export type Outcome =
  | { readonly _tag: "Answered"; readonly answer: Answer }
  | { readonly _tag: "Failed"; readonly reason: string };

const failed = (reason: string): Outcome => ({ _tag: "Failed", reason });

const frameLimit = 64 * 1024;
const errorOutputKept = 2000;
const endsAtMostAfterItsKill = Duration.seconds(1);

const linesOf = (id: string) => ({
  start: `\n__DM_BENCH_LOGIN_SHELL_START_${id}__\n`,
  end: `\n__DM_BENCH_LOGIN_SHELL_END_${id}__\n`,
});

const recordsOfWanted = `for n in ${wanted.join(" ")}; do eval "s=\\\${$n+x} v=\\\${$n-}"; if [ -n "$s" ]; then printf "%s=%s\\0" "$n" "$v" || exit 1; fi; done`;

const commandOf = (lines: ReturnType<typeof linesOf>) =>
  `printf '%s' '${lines.start}'; /bin/sh -c '${recordsOfWanted}' && printf '%s' '${lines.end}'`;

type Frame =
  | { readonly _tag: "Before"; readonly tail: string }
  | { readonly _tag: "Inside"; readonly text: string }
  | { readonly _tag: "Complete"; readonly body: string }
  | { readonly _tag: "TooLarge" };

const framed = (frame: Frame, text: string, lines: ReturnType<typeof linesOf>): Frame => {
  if (frame._tag === "Complete" || frame._tag === "TooLarge") {
    return frame;
  }
  if (frame._tag === "Before") {
    const seen = `${frame.tail}${text}`;
    const at = seen.indexOf(lines.start);
    return at === -1
      ? { _tag: "Before", tail: seen.slice(-(lines.start.length - 1)) }
      : framed({ _tag: "Inside", text: "" }, seen.slice(at + lines.start.length), lines);
  }
  const inside = `${frame.text}${text}`;
  const at = inside.indexOf(lines.end);
  const body = at === -1 ? inside : inside.slice(0, at);
  if (Buffer.byteLength(body) > frameLimit + (at === -1 ? lines.end.length : 0)) {
    return { _tag: "TooLarge" };
  }
  return at === -1 ? { _tag: "Inside", text: inside } : { _tag: "Complete", body };
};

const answerOf = (body: string): Outcome => {
  if (!body.endsWith("\0")) {
    return failed("its answer does not end with a NUL");
  }
  const answer = new Map<string, string>();
  const names = new Set<string>();
  for (const record of body.slice(0, -1).split("\0")) {
    const at = record.indexOf("=");
    const name = record.slice(0, Math.max(at, 0));
    if (at < 1 || names.has(name) || !wanted.includes(name)) {
      return failed(
        "its answer holds a record that is no single `NAME=value` of the variables asked",
      );
    }
    names.add(name);
    answer.set(name, record.slice(at + 1));
  }
  return answer.has("PATH") ? { _tag: "Answered", answer } : failed("its answer holds no PATH");
};

const endGroup = (child: ChildProcess) => {
  child.stdout?.destroy();
  child.stderr?.destroy();
  if (child.pid === undefined) {
    return;
  }
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    return;
  }
};

interface Started {
  readonly _tag: "Started";
  readonly child: ChildProcess;
  readonly exited: Promise<void>;
  readonly lines: ReturnType<typeof linesOf>;
}

const answerOfRun = ({ child, lines }: Started): Effect.Effect<Outcome> =>
  Effect.callback<Outcome>((resume) => {
    let frame: Frame = { _tag: "Before", tail: "" };
    let exitedWell = false;
    let errors = "";
    let answered = false;
    const answer = (outcome: Outcome) => {
      if (!answered) {
        answered = true;
        const said = errors.trim();
        resume(
          Effect.succeed(
            outcome._tag === "Failed" && said.length > 0
              ? failed(`${outcome.reason}: ${said}`)
              : outcome,
          ),
        );
      }
    };
    const answerOnceWhole = () => {
      if (frame._tag === "TooLarge") {
        answer(failed(`its answer is longer than ${frameLimit} bytes`));
      } else if (frame._tag === "Complete" && exitedWell) {
        answer(answerOf(frame.body));
      }
    };
    child.stdout?.setEncoding("utf8").on("data", (text: string) => {
      frame = framed(frame, text, lines);
      answerOnceWhole();
    });
    child.stderr?.setEncoding("utf8").on("data", (text: string) => {
      errors = `${errors}${text}`.slice(-errorOutputKept);
    });
    child.once("error", (error) => answer(failed(error.message)));
    child.once("exit", (code, signal) => {
      if (code === 0) {
        exitedWell = true;
        answerOnceWhole();
      } else {
        answer(
          failed(signal === null ? `it ended with code ${code}` : `it was ended by ${signal}`),
        );
      }
    });
    child.once("close", () => answer(failed("it printed no whole answer between the markers")));
  });

/**
 * Runs the shell as a login and interactive shell in a process group of its own, with no input,
 * and answers within `limit`, or none. The group is killed as the run ends, however it ended; its
 * end is awaited there when the run was interrupted, else beside, in `scope`.
 */
export const runLoginShell = (
  program: string,
  limit: Duration.Duration,
  scope: Scope.Scope,
): Effect.Effect<Outcome | undefined> =>
  Effect.acquireUseRelease(
    Effect.sync((): Started | Outcome => {
      const lines = linesOf(randomUUID().replaceAll("-", ""));
      try {
        const child = spawn(program, ["-ilc", commandOf(lines)], {
          detached: true,
          stdio: ["ignore", "pipe", "pipe"],
        });
        const exited = new Promise<void>((settled) => {
          child.once("exit", () => settled());
          child.once("error", () => settled());
        });
        return { _tag: "Started", child, exited, lines };
      } catch (error) {
        return failed(error instanceof Error ? error.message : String(error));
      }
    }),
    (started) =>
      started._tag === "Started"
        ? Effect.map(Effect.timeoutOption(answerOfRun(started), limit), Option.getOrUndefined)
        : Effect.succeed(started),
    (started, exit) => {
      if (started._tag !== "Started") {
        return Effect.void;
      }
      endGroup(started.child);
      const ended = Effect.timeoutOption(
        Effect.promise(() => started.exited),
        endsAtMostAfterItsKill,
      );
      return Exit.hasInterrupts(exit)
        ? Effect.asVoid(ended)
        : Effect.asVoid(Effect.forkIn(ended, scope));
    },
  );
