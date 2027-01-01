import { spawn } from "node:child_process";
import type { SpawnOptions } from "node:child_process";
import { constants as osConstants } from "node:os";
import { stderr, stdin } from "node:process";
import { setTimeout as sleep } from "node:timers/promises";

import { addDescendants, killAndConfirm, readProcesses } from "./launch-test/processes.ts";
import type { SeenProcess } from "./launch-test/processes.ts";

const graceMillis = 10_000;
const cannotStart = 127;

/** The exit code of a command that was ended at its limit, as `timeout` of GNU coreutils gives it. */
export const ranTooLong = 124;

export const exitCodeOf = (signal: NodeJS.Signals): number => 128 + osConstants.signals[signal];

export const endingSignals = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

const longestTimerMillis = 2 ** 31 - 1;

/** Whether a timer can wait that long: https://nodejs.org/api/timers.html#settimeoutcallback-delay-args */
export const isTimerLength = (millis: number): boolean =>
  millis > 0 && millis <= longestTimerMillis;

const treeBelow = async (pid: number | undefined): Promise<Map<string, SeenProcess>> => {
  const tree = new Map<string, SeenProcess>();
  addDescendants(await readProcesses(), pid, tree);
  return tree;
};

/**
 * Runs a command in this process's group and gives its exit code as a shell counts it. It is handed
 * each ending signal, and a SIGTERM at `limitMillis`; ten seconds later at most, all of it is killed.
 * Throws, with nothing started, where no timer can wait for `limitMillis`.
 */
export const runToEnd = async (
  command: ReadonlyArray<string>,
  {
    limitMillis,
    ...options
  }: Pick<SpawnOptions, "cwd" | "env" | "stdio"> & { readonly limitMillis?: number } = {},
): Promise<number> => {
  if (limitMillis !== undefined && !isTimerLength(limitMillis)) {
    throw new RangeError(`No timer can wait for ${limitMillis} ms.`);
  }
  const [program = "", ...args] = command;
  const child = spawn(program, args, { stdio: "inherit", ...options });
  const over = new AbortController();
  const ended = new Promise<number>((settle) => {
    child.once("error", (error) => {
      stderr.write(`${program} did not start: ${error.message}\n`);
      settle(cannotStart);
    });
    child.once("exit", (code, signal) => settle(code ?? exitCodeOf(signal ?? "SIGKILL")));
  });
  const passed = (millis: number): Promise<boolean> =>
    sleep(millis, true, { signal: over.signal }).catch(() => false);

  let endedWith: number | undefined;
  let ending: Promise<void> | undefined;
  const end = async (signal: NodeJS.Signals) => {
    const tree = await treeBelow(child.pid).catch(() => new Map<string, SeenProcess>());
    const terminalToldTheGroup = signal === "SIGINT" && stdin.isTTY;
    if (!terminalToldTheGroup) {
      child.kill(signal);
    }
    await Promise.race([ended, passed(graceMillis)]);
    child.kill("SIGKILL");
    await killAndConfirm(tree, performance.now() + graceMillis);
  };
  const handOn = (signal: NodeJS.Signals) => {
    if (ending !== undefined) {
      return;
    }
    endedWith = exitCodeOf(signal);
    ending = end(signal);
  };
  for (const signal of endingSignals) {
    process.on(signal, handOn);
  }
  if (limitMillis !== undefined) {
    void passed(limitMillis).then((late) => {
      if (late && ending === undefined) {
        endedWith = ranTooLong;
        ending = end("SIGTERM");
      }
    });
  }

  const code = await ended;
  over.abort();
  await ending;
  for (const signal of endingSignals) {
    process.off(signal, handOn);
  }
  return endedWith ?? code;
};
