import { openSync, renameSync, writeSync } from "node:fs";
import { join } from "node:path";

export const logFileNames = {
  current: "dm-bench.log",
  previous: "dm-bench.previous.log",
} as const;

export interface LogFile {
  readonly file: string;
  /** Appends to the file; a write that fails is told once through `trouble` and dropped. */
  readonly write: (chunk: string | Uint8Array) => void;
}

const isMissing = (error: unknown): boolean =>
  error instanceof Error && "code" in error && error.code === "ENOENT";

const reasonOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/**
 * Opens a new log file in the Data Folder, keeping the run before's under the second name in
 * place of the one before it. A log that cannot be kept never stops a start: what went wrong
 * is told through `trouble`, and a file that cannot be opened is written to nowhere.
 */
export const startLogFile = (dataFolder: string, trouble: (line: string) => void): LogFile => {
  const file = join(dataFolder, logFileNames.current);
  try {
    renameSync(file, join(dataFolder, logFileNames.previous));
  } catch (error) {
    if (!isMissing(error)) {
      trouble(`the log of the run before stays in ${file}: ${reasonOf(error)}`);
    }
  }
  let descriptor: number | undefined;
  try {
    descriptor = openSync(file, "a", 0o600);
  } catch (error) {
    trouble(`no log is kept: ${file} could not be opened: ${reasonOf(error)}`);
  }
  let failed = false;
  const write = (chunk: string | Uint8Array) => {
    if (descriptor === undefined || failed) {
      return;
    }
    try {
      writeSync(descriptor, typeof chunk === "string" ? Buffer.from(chunk) : chunk);
    } catch (error) {
      failed = true;
      trouble(`the log ${file} is kept no further: ${reasonOf(error)}`);
    }
  };
  return { file, write };
};
