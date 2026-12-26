/**
 * The Host as a process of its own, started by the Shell on the Node that Electron contains.
 *
 * The Shell hands it the Window's access in its environment, which the Host removes at
 * once, and keeps a pipe on its standard input. Closing that pipe tells the Host to stop;
 * the system closes it too when the Shell's process is gone, however it ended, so a Host
 * that a Shell started never outlives it.
 */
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

// How long a Host that was told to stop gets to end by itself, stopping its Harnesses
// first, before the Shell ends its process.
const stopBoundMilliseconds = 30_000;

// The line in which the Host gives out its address, read only once it is whole.
const addressLine = /listening on (ws:\/\/\S+)\r?\n/u;

/** Starts the Host. */
export const startHostProcess = (start: HostStart): HostProcess => {
  const child = spawn(
    process.execPath,
    [start.program, "--port", "0", "--data-folder", start.dataFolder, "--stop-when-input-ends"],
    {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1", DM_BENCH_HOST_ACCESS: start.access },
      stdio: ["pipe", "pipe", "pipe"],
      // A process group of its own: a Ctrl+C in the terminal reaches the Shell, which
      // stops the Host, and not the Host directly.
      detached: true,
    },
  );
  const ended = new Promise<number | null>((settle) => {
    child.once("exit", (code) => settle(code));
    child.once("error", () => settle(null));
  });

  // What the Host reports goes on to the Shell's own output; until it gives out its
  // address, it is also read for that.
  const address = new Promise<string>((resolve, reject) => {
    let reported: string | null = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout.write(chunk);
      if (reported === null) {
        return;
      }
      reported += chunk.toString();
      const url = addressLine.exec(reported)?.[1];
      if (url !== undefined) {
        reported = null;
        resolve(url);
      }
    });
    // Once the address was given out, this changes nothing.
    void ended.then((code) => {
      reject(new Error(`The Host ended with ${code} before it gave out its address.`));
    });
  });
  child.stderr.on("data", (chunk: Buffer) => {
    stderr.write(chunk);
  });

  const stop = async () => {
    child.stdin.end();
    AbortSignal.timeout(stopBoundMilliseconds).addEventListener("abort", () => {
      child.kill("SIGKILL");
    });
    await ended;
  };
  return { address, ended, stop };
};
