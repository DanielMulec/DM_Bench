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
 * the process groups of Claude Code's processes as they start (`+<group>`) and end
 * (`-<group>`). A Claude Code process runs nothing before the guard was told of its group:
 * it starts as an `sh` that waits for a line on its input before it becomes Claude Code. When the pipe ends, which the system makes it do when the Host's process is
 * gone, the guard kills every group it still keeps, at once, and ends itself: the Host's
 * records never rely on Claude Code ending cleanly, and a second signal later could reach a
 * group whose number the system gave out again meanwhile. A group that ended is taken back,
 * for the same reason; the system gives no group's number out again while the group lives.
 */
import { spawn } from "node:child_process";
import type {
  ChildProcess,
  ChildProcessWithoutNullStreams,
  SpawnOptions,
} from "node:child_process";

// The guard's program, for `sh -c`: it keeps the groups it was told of, and kills those still
// kept once its input ends. Only a group written as digits is kept.
const guardProgram = `
groups=''
while IFS= read -r line; do
  group=\${line#?}
  case $group in ''|*[!0-9]*) continue ;; esac
  case $line in
    +*) groups="$groups $group" ;;
    -*)
      kept=''
      for one in $groups; do [ "$one" = "$group" ] || kept="$kept $one"; done
      groups=$kept
      ;;
  esac
done
for one in $groups; do kill -KILL -"$one" 2>/dev/null; done
`;

// A stream that can stop keeping the process alive, as a pipe to a child process is a socket.
const canUnref = (stream: object): stream is { readonly unref: () => void } =>
  "unref" in stream && typeof stream.unref === "function";

/** The guard of a run of the Host. */
export interface OrphanGuard {
  /** Tells the guard of the process group of a Claude Code process that started. */
  readonly watch: (group: number) => void;
  /** Takes back the process group of a Claude Code process that ended. */
  readonly release: (group: number) => void;
  /** Ends the guard's input, as the Host's end does: it ends every group still watched. */
  readonly end: () => void;
  /** The guard's own process. */
  readonly process: ChildProcess;
}

/**
 * Starts a guard. It keeps neither the Host's process alive nor the Host waiting for it, and a
 * guard that is gone, or never started, takes nothing more and leaves the Host running.
 */
export const startOrphanGuard = (): OrphanGuard => {
  const guard = spawn("/bin/sh", ["-c", guardProgram], {
    stdio: ["pipe", "ignore", "ignore"],
    detached: true,
  });
  guard.on("error", () => {});
  const input = guard.stdin;
  input?.on("error", () => {});
  guard.unref();
  // The pipe would keep the Host's process alive while it is open.
  if (input !== null && canUnref(input)) {
    input.unref();
  }
  const write = (line: string) => {
    if (input !== null && input.writable) {
      input.write(`${line}\n`);
    }
  };
  return {
    watch: (group) => write(`+${group}`),
    release: (group) => write(`-${group}`),
    end: () => input?.end(),
    process: guard,
  };
};

let guardOfThisHost: OrphanGuard | undefined;

/** The guard of this run of the Host, started the first time it is asked for. */
export const orphanGuard = (): OrphanGuard => {
  guardOfThisHost ??= startOrphanGuard();
  return guardOfThisHost;
};

// The start of a guarded process, for `sh -c` with the command and its arguments after it: it
// reads one line, the gate, from its input, and only then becomes the command, as the same
// process in the same group. An input that ends first, as when the Host is killed before it
// opened the gate, leaves it without starting the command. `sh` reads the line alone, and the
// command reads the rest of the input.
export const gatedStart = 'IFS= read -r gate || exit 1; exec "$@"';

/**
 * Starts the command in a process group of its own that the guard of this run of the Host
 * watches before the command runs: the group is written to the guard, then the gate is opened,
 * in this one step and before the caller writes anything to the process's input.
 */
export const spawnGuarded = (
  command: string,
  args: ReadonlyArray<string>,
  options: Pick<SpawnOptions, "cwd" | "env" | "signal">,
): ChildProcessWithoutNullStreams => {
  const guard = orphanGuard();
  const started = spawn("/bin/sh", ["-c", gatedStart, "sh", command, ...args], {
    ...options,
    stdio: ["pipe", "pipe", "pipe"],
    detached: true,
  });
  if (started.pid !== undefined) {
    guard.watch(started.pid);
  }
  started.stdin.write("open\n");
  return started;
};
