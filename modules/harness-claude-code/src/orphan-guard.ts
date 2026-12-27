/**
 * The guard that ends Claude Code's processes once the Host is gone, however the Host ended.
 * Measured against Claude Code 2.1.358 on 27 December 2026: when the process that started
 * Claude Code is killed in the middle of a Turn, Claude Code goes on with the Turn to its end,
 * running its tools unattended, and only then ends; its input ending does not stop it. The
 * Host's own stop interrupts each Turn first and ends Claude Code's processes itself, but a
 * Host that is killed can do neither.
 *
 * So the first Claude Code process the Host starts also starts this guard: a small `sh` process
 * in a process group of its own, which reads, on a pipe whose other end only the Host holds,
 * the process groups of Claude Code's processes as they start (`+<group>`), answering each on
 * its output, and as they end (`-<group>`). A Claude Code process runs nothing before the guard
 * answered for its group: it starts as an `sh` that waits for a line on a pipe of its own, the
 * gate, before it becomes Claude Code, and a gate the guard did not answer for stays shut. When
 * the guard's pipe ends, which the system makes it do when the Host's process is gone, the guard
 * kills every group it still keeps, at once, and ends itself: the Host's records never rely on
 * Claude Code ending cleanly, and a second signal later could reach a group whose number the
 * system gave out again meanwhile. A group that ended is taken back, for the same reason; the
 * system gives no group's number out again while the group lives.
 */
import { spawn } from "node:child_process";
import type {
  ChildProcess,
  ChildProcessWithoutNullStreams,
  SpawnOptions,
} from "node:child_process";

// The guard's program, for `sh -c`: it keeps the groups it was told of, answers each on its
// output, and kills those still kept once its input ends. Only a group written as digits is
// kept. An answer that can no longer be read, as when the Host is gone, does not end it.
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

/** How long a guard is given to answer for a group before the group's process is not started. */
const answerWithin = 5000;

// A stream that can stop keeping the process alive, as a pipe to a child process is a socket.
const canUnref = (stream: object): stream is { readonly unref: () => void } =>
  "unref" in stream && typeof stream.unref === "function";

/** The guard of a run of the Host. */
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
  /** Whether the guard runs and takes groups. */
  readonly runs: () => boolean;
  /** The guard's own process. */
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
  // Those who wait for the guard's answer for a group, by the group.
  const waiting = new Map<number, Array<(answered: boolean) => void>>();
  let gone = false;
  const giveUp = () => {
    gone = true;
    for (const answers of waiting.values()) {
      for (const answer of answers) {
        answer(false);
      }
    }
    waiting.clear();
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
      for (const answer of waiting.get(group) ?? []) {
        answer(true);
      }
      waiting.delete(group);
    }
  });
  guard.unref();
  // The pipes would keep the Host's process alive while they are open.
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
      const limit = AbortSignal.timeout(answerWithin);
      const answer = (answered: boolean) => {
        limit.removeEventListener("abort", late);
        resolve(answered);
      };
      const late = () => {
        waiting.set(
          group,
          (waiting.get(group) ?? []).filter((waits) => waits !== answer),
        );
        resolve(false);
      };
      limit.addEventListener("abort", late, { once: true });
      waiting.set(group, [...(waiting.get(group) ?? []), answer]);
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

/** The guard of this run of the Host, started the first time it is asked for and again when it is gone. */
export const orphanGuard = (): OrphanGuard => {
  if (guardOfThisHost === undefined || !guardOfThisHost.runs()) {
    guardOfThisHost = startOrphanGuard();
  }
  return guardOfThisHost;
};

/**
 * The start of a guarded process, for `sh -c` with the command and its arguments after it: it
 * reads one line, the gate, from its fourth descriptor, and only then becomes the command, as
 * the same process in the same group, with the gate closed. A gate that ends first, as when
 * the Host is killed before the guard answered or the guard did not answer, leaves it without
 * starting the command. The command's input waits in its pipe meanwhile.
 */
export const gatedStart = 'IFS= read -r gate <&3 || exit 1; exec 3<&-; exec "$@"';

const hasStreams = (child: ChildProcess): child is ChildProcessWithoutNullStreams =>
  child.stdin !== null && child.stdout !== null && child.stderr !== null;

// The gate's pipe, which the Host writes and ends.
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
 * Starts the command in a process group of its own and opens its gate once the guard answered
 * for the group, so that the command never runs unwatched; a guard that does not answer in
 * time leaves the gate shut, and the process ends without starting the command, which the
 * Host's log tells. What the caller writes to the process's input meanwhile waits for it.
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
  // A process that did not start tells it by its error, which its caller takes.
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
