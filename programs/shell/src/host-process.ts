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
  /** The address the Host gave out, such as `ws://127.0.0.1:4100/connection`. */
  readonly url: string;
  /** Settles with the Host's exit code when its process has ended, for any reason. */
  readonly ended: Promise<number | null>;
  /** Tells the Host to stop and settles when its process has ended. */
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

/** Starts the Host and waits for the address it reports. */
export const startHostProcess = (start: HostStart): Promise<HostProcess> =>
  new Promise((resolve, reject) => {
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
    });
    const stop = async () => {
      child.stdin.end();
      AbortSignal.timeout(stopBoundMilliseconds).addEventListener("abort", () => {
        child.kill("SIGKILL");
      });
      await ended;
    };

    // What the Host reports goes on to the Shell's own output; until it gives out its
    // address, it is also read for that.
    let reported: string | null = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout.write(chunk);
      if (reported === null) {
        return;
      }
      reported += chunk.toString();
      const url = /listening on (ws:\/\/\S+)/u.exec(reported)?.[1];
      if (url !== undefined) {
        reported = null;
        resolve({ url, ended, stop });
      }
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr.write(chunk);
    });
    child.once("error", reject);
    // Once the address was given out, this changes nothing.
    void ended.then((code) => {
      reject(new Error(`The Host ended with ${code} before it gave out its address.`));
    });
  });
