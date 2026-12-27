import { spawn } from "node:child_process";
import { stderr, stdout } from "node:process";

export interface HostProcess {
  /** The address the Host gives out, such as `ws://127.0.0.1:4100/connection`. Fails when
   * the Host ended before it gave one out. */
  readonly address: Promise<string>;
  /** Settles with the Host's exit code when its process has ended, for any reason. */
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
}

const hostStopGraceMilliseconds = 30_000;

const wholeAddressLine = /listening on (ws:\/\/\S+)\r?\n/u;

/**
 * Starts the Host as a process of its own on the Node that Electron contains (ADR 0007). The
 * Shell hands it the Window's access in its environment, which the Host removes at once, and
 * keeps a pipe on its standard input: closing the pipe tells the Host to stop, and the system
 * closes it too when the Shell's process is gone, however it ended, so a Host that a Shell
 * started never outlives it.
 */
export const startHostProcess = (start: HostStart): HostProcess => {
  const child = spawn(
    process.execPath,
    [start.program, "--port", "0", "--data-folder", start.dataFolder, "--stop-when-input-ends"],
    {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", DM_BENCH_HOST_ACCESS: start.access },
      stdio: ["pipe", "pipe", "pipe"],
      // A Ctrl+C in the terminal reaches its foreground process group only (#41).
      detached: true,
    },
  );
  const ended = new Promise<number | null>((settle) => {
    child.once("exit", (code) => settle(code));
    child.once("error", () => settle(null));
  });

  const address = new Promise<string>((resolve, reject) => {
    let readUntilAddress: string | null = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout.write(chunk);
      if (readUntilAddress === null) {
        return;
      }
      readUntilAddress += chunk.toString();
      const url = wholeAddressLine.exec(readUntilAddress)?.[1];
      if (url !== undefined) {
        readUntilAddress = null;
        resolve(url);
      }
    });
    void ended.then((code) => {
      reject(new Error(`The Host ended with ${code} before it gave out its address.`));
    });
  });
  child.stderr.on("data", (chunk: Buffer) => {
    stderr.write(chunk);
  });

  const stop = async () => {
    child.stdin.end();
    AbortSignal.timeout(hostStopGraceMilliseconds).addEventListener("abort", () => {
      child.kill("SIGKILL");
    });
    await ended;
  };
  return { address, ended, stop };
};
