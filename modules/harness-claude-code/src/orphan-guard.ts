import { spawn } from "node:child_process";
import type {
  ChildProcess,
  ChildProcessWithoutNullStreams,
  SpawnOptions,
} from "node:child_process";

const guardProgram = `
trap '' PIPE HUP INT
groups=''
while IFS= read -r line; do
  group=\${line#?}
  case $group in ''|*[!0-9]*) continue ;; esac
  case $line in
    +*)
      groups="$groups $group"
      echo "$group" 2>/dev/null
      ;;
    -*)
      kept=''
      for one in $groups; do [ "$one" = "$group" ] || kept="$kept $one"; done
      groups=$kept
      ;;
  esac
done
for one in $groups; do kill -KILL -"$one" 2>/dev/null; done
`;

const answerWithinMillis = 5000;

const canUnref = (stream: object): stream is { readonly unref: () => void } =>
  "unref" in stream && typeof stream.unref === "function";

/**
 * The guard of a run of the Host, which ends Claude Code's processes however the Host ended. On
 * Claude Code 2.1.358 (#52), one whose starter is killed mid-Turn runs the Turn to its end, its
 * tools unattended; its input ending does not stop it.
 */
export interface OrphanGuard {
  /**
   * Tells the guard of the process group of a Claude Code process that starts; whether the
   * guard answered for it in time, which a guard that is gone never does.
   */
  readonly watch: (group: number) => Promise<boolean>;
  /** Takes back the process group of a Claude Code process that ended. */
  readonly release: (group: number) => void;
  /** Ends the guard's input, as the Host's end does: it kills every group still watched. */
  readonly end: () => void;
  readonly runs: () => boolean;
  readonly process: ChildProcess;
}

/**
 * Starts a guard. It keeps neither the Host's process alive nor the Host waiting for it, and a
 * guard that is gone, or never started, answers for no group and leaves the Host running.
 */
export const startOrphanGuard = (): OrphanGuard => {
  const guard = spawn("/bin/sh", ["-c", guardProgram], {
    stdio: ["pipe", "pipe", "ignore"],
    detached: true,
  });
  const waitingForAnswer = new Map<number, Array<(answered: boolean) => void>>();
  let gone = false;
  const giveUp = () => {
    gone = true;
    for (const answers of waitingForAnswer.values()) {
      for (const answer of answers) {
        answer(false);
      }
    }
    waitingForAnswer.clear();
  };
  guard.on("error", giveUp);
  guard.on("exit", giveUp);
  const input = guard.stdin;
  input.on("error", giveUp);
  let told = "";
  guard.stdout.on("data", (chunk: Buffer) => {
    told += chunk.toString();
    const lines = told.split("\n");
    told = lines.pop() ?? "";
    for (const line of lines) {
      const group = Number(line);
      for (const answer of waitingForAnswer.get(group) ?? []) {
        answer(true);
      }
      waitingForAnswer.delete(group);
    }
  });
  guard.unref();
  for (const stream of [input, guard.stdout]) {
    if (canUnref(stream)) {
      stream.unref();
    }
  }
  const write = (line: string) => {
    if (!gone && input.writable) {
      input.write(`${line}\n`);
    }
  };
  const watch = (group: number) =>
    new Promise<boolean>((resolve) => {
      if (gone) {
        resolve(false);
        return;
      }
      const limit = AbortSignal.timeout(answerWithinMillis);
      const answer = (answered: boolean) => {
        limit.removeEventListener("abort", late);
        resolve(answered);
      };
      const late = () => {
        waitingForAnswer.set(
          group,
          (waitingForAnswer.get(group) ?? []).filter((waits) => waits !== answer),
        );
        resolve(false);
      };
      limit.addEventListener("abort", late, { once: true });
      waitingForAnswer.set(group, [...(waitingForAnswer.get(group) ?? []), answer]);
      write(`+${group}`);
    });
  return {
    watch,
    release: (group) => write(`-${group}`),
    end: () => input.end(),
    runs: () => !gone,
    process: guard,
  };
};

let guardOfThisHost: OrphanGuard | undefined;

/** The guard of this run of the Host, started when first asked for and again once it is gone. */
export const orphanGuard = (): OrphanGuard => {
  if (guardOfThisHost === undefined || !guardOfThisHost.runs()) {
    guardOfThisHost = startOrphanGuard();
  }
  return guardOfThisHost;
};

/**
 * The start of a guarded process, for `sh -c` with the command and its arguments after it: it
 * reads one line, the gate, from descriptor 3, and only then becomes the command in the same
 * process and group. A gate that ends first, as when the Host is killed, starts nothing.
 */
export const gatedStart = 'IFS= read -r gate <&3 || exit 1; exec 3<&-; exec "$@"';

const hasStreams = (child: ChildProcess): child is ChildProcessWithoutNullStreams =>
  child.stdin !== null && child.stdout !== null && child.stderr !== null;

const isGate = (
  stream: unknown,
): stream is { readonly end: (line: string) => void; readonly destroy: () => void } =>
  typeof stream === "object" &&
  stream !== null &&
  "end" in stream &&
  typeof stream.end === "function" &&
  "destroy" in stream &&
  typeof stream.destroy === "function";

/**
 * Starts the command in a process group of its own, and opens its gate only once the guard
 * answered for the group in time, else ends without starting it; input written meanwhile waits. A
 * process that did not start is returned as it is, and tells it by its error.
 */
export const spawnGuarded = (
  command: string,
  args: ReadonlyArray<string>,
  options: Pick<SpawnOptions, "cwd" | "env" | "signal">,
  guard: OrphanGuard = orphanGuard(),
): ChildProcessWithoutNullStreams => {
  const started = spawn("/bin/sh", ["-c", gatedStart, "sh", command, ...args], {
    ...options,
    stdio: ["pipe", "pipe", "pipe", "pipe"],
    detached: true,
  });
  const gate = started.stdio[3];
  if (!hasStreams(started) || !isGate(gate)) {
    started.kill("SIGKILL");
    throw new Error("A guarded process started without its pipes.");
  }
  const pid = started.pid;
  if (pid === undefined) {
    return started;
  }
  void guard.watch(pid).then((answered) => {
    if (answered) {
      gate.end("open\n");
      return;
    }
    gate.destroy();
    process.emitWarning(
      "Claude Code was not started: the guard that ends it once the Host is gone did not answer.",
      { code: "DM_BENCH_GUARD_DID_NOT_ANSWER" },
    );
  });
  return started;
};
