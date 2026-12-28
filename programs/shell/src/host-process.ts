import { spawn } from "node:child_process";
import { stderr, stdout } from "node:process";
import { setTimeout as sleep } from "node:timers/promises";

export interface HostProcess {
  /** The address the Host gives out, such as `ws://127.0.0.1:4100/connection`. Fails when
   * the Host ended before it gave one out. */
  readonly address: Promise<string>;
  /** Settles with the Host's exit code when its process has ended, for any reason, and its
   * output is read or a limited time has passed. */
  readonly ended: Promise<number | null>;
  /** Tells the Host to stop, also while it is still starting, and settles when its process
   * has ended. */
  readonly stop: () => Promise<void>;
}

export interface HostStart {
  /** The Host program's main file. */
  readonly program: string;
  readonly dataFolder: string;
  readonly access: string;
  /** Starts the Host with no Module, so that no Harness starts and none of its files is written. */
  readonly noModules: boolean;
  /** Takes what the Host prints, besides the Shell's own standard output and error. */
  readonly log: (chunk: Uint8Array) => void;
}

/** The Host ended before it gave out its address, with the last lines it printed. */
export class HostEndedEarly extends Error {
  readonly code: number | null;
  readonly lastWords: string;

  constructor(code: number | null, lastWords: string) {
    super(`The Host ended with ${code} before it gave out its address.`);
    this.name = "HostEndedEarly";
    this.code = code;
    this.lastWords = lastWords;
  }
}

export const isHostEndedEarly = (error: unknown): error is HostEndedEarly =>
  error instanceof Error && error.name === "HostEndedEarly" && "lastWords" in error;

const lastWordsLines = 12;
const lastWordsBytes = 8192;
// A process's exit can come before the end of its output: https://nodejs.org/api/child_process.html#event-close
const lastOutputWaitMilliseconds = 1000;

const lastNonEmptyLinesOf = (printed: string, count: number): string =>
  printed
    .split(/\r?\n/u)
    .filter((line) => line.trim() !== "")
    .slice(-count)
    .join("\n");

const hostStopGraceMilliseconds = 30_000;

const wholeAddressLine = /listening on (ws:\/\/\S+)\r?\n/u;

/**
 * Starts the Host as a process of its own on the Node that Electron contains (ADR 0007), with
 * the Window's access in its environment. The end of its standard input asks the Host to stop;
 * the system ends that input too when the Shell's process is gone, however it ended.
 */
export const startHostProcess = (start: HostStart): HostProcess => {
  const child = spawn(
    process.execPath,
    [
      start.program,
      "--port",
      "0",
      "--data-folder",
      start.dataFolder,
      "--stop-when-input-ends",
      ...(start.noModules ? ["--no-modules"] : []),
    ],
    {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", DM_BENCH_HOST_ACCESS: start.access },
      stdio: ["pipe", "pipe", "pipe"],
      // A Ctrl+C in the terminal reaches its foreground process group only (#41).
      detached: true,
    },
  );
  const exited = new Promise<number | null>((settle) => {
    child.once("exit", (code) => settle(code));
    child.once("error", () => settle(null));
  });
  const outputRead = new Promise<void>((settle) => {
    child.once("close", () => settle());
    child.once("error", () => settle());
  });
  const ended = exited.then(async (code) => {
    await Promise.race([outputRead, sleep(lastOutputWaitMilliseconds, undefined, { ref: false })]);
    return code;
  });
  let beforeAddress: {
    printed: Buffer;
    readUntilAddress: string;
    exited: boolean;
  } | null = { printed: Buffer.alloc(0), readUntilAddress: "", exited: false };
  const printed = (chunk: Buffer, to: NodeJS.WritableStream) => {
    to.write(chunk);
    start.log(chunk);
    if (beforeAddress !== null) {
      const joined = Buffer.concat([beforeAddress.printed, chunk]);
      beforeAddress.printed = joined.subarray(Math.max(0, joined.length - lastWordsBytes));
    }
  };
  const address = new Promise<string>((resolve, reject) => {
    child.stdout.on("data", (chunk: Buffer) => {
      printed(chunk, stdout);
      if (beforeAddress === null || beforeAddress.exited) {
        return;
      }
      beforeAddress.readUntilAddress += chunk.toString();
      const url = wholeAddressLine.exec(beforeAddress.readUntilAddress)?.[1];
      if (url !== undefined) {
        beforeAddress = null;
        resolve(url);
      }
    });
    void exited.then(() => {
      if (beforeAddress !== null) {
        beforeAddress.exited = true;
      }
    });
    void ended.then((code) => {
      if (beforeAddress !== null) {
        reject(
          new HostEndedEarly(
            code,
            lastNonEmptyLinesOf(beforeAddress.printed.toString(), lastWordsLines),
          ),
        );
      }
    });
  });
  child.stderr.on("data", (chunk: Buffer) => printed(chunk, stderr));

  const stop = async () => {
    child.stdin.end();
    AbortSignal.timeout(hostStopGraceMilliseconds).addEventListener("abort", () => {
      child.kill("SIGKILL");
    });
    await ended;
  };
  return { address, ended, stop };
};
