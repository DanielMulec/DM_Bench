import { closeSync, constants, fstatSync, openSync, renameSync, writeSync } from "node:fs";
import { join } from "node:path";

export const logFileNames = {
  current: "dm-bench.log",
  previous: "dm-bench.previous.log",
} as const;

export interface LogFile {
  /** The file the log is kept in; undefined when it could not be opened. */
  readonly file: string | undefined;
  /** Appends to the file; a write that fails is told once through `trouble` and dropped. */
  readonly write: (chunk: string | Uint8Array) => void;
  /** What went wrong while the log was started, for the caller to tell once it can log. */
  readonly startProblems: ReadonlyArray<string>;
}

const isMissing = (error: unknown): boolean =>
  error instanceof Error && "code" in error && error.code === "ENOENT";

const reasonOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

// O_NONBLOCK keeps an open of a named pipe from waiting for a reader, and O_NOFOLLOW refuses a
// link: https://man7.org/linux/man-pages/man7/fifo.7.html, https://man7.org/linux/man-pages/man2/open.2.html
const appendToOwnFile =
  constants.O_WRONLY |
  constants.O_APPEND |
  constants.O_CREAT |
  constants.O_NONBLOCK |
  constants.O_NOFOLLOW;

const openRegularFile = (file: string, problems: Array<string>): number | undefined => {
  let descriptor: number | undefined;
  try {
    descriptor = openSync(file, appendToOwnFile, 0o600);
    if (!fstatSync(descriptor).isFile()) {
      throw new Error("it is no regular file");
    }
    return descriptor;
  } catch (error) {
    if (descriptor !== undefined) {
      closeSync(descriptor);
    }
    problems.push(`no log is kept: ${file} could not be opened: ${reasonOf(error)}`);
    return undefined;
  }
};

/**
 * Opens a new log file in the Data Folder, keeping the run before's under the second name in
 * place of the one before it. A log that cannot be kept never stops a start, and a file that
 * cannot be opened is written to nowhere.
 */
export const startLogFile = (dataFolder: string, trouble: (line: string) => void): LogFile => {
  const file = join(dataFolder, logFileNames.current);
  const startProblems: Array<string> = [];
  try {
    renameSync(file, join(dataFolder, logFileNames.previous));
  } catch (error) {
    if (!isMissing(error)) {
      startProblems.push(`the log of the run before stays in ${file}: ${reasonOf(error)}`);
    }
  }
  const descriptor = openRegularFile(file, startProblems);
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
  return { file: descriptor === undefined ? undefined : file, write, startProblems };
};
