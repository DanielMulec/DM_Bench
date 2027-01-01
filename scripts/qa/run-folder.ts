import { Schema } from "effect";
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";

import { replaceFile } from "../replace-file.ts";

const Process = Schema.Struct({
  pid: Schema.Int,
  started: Schema.String,
  command: Schema.String,
});

const Started = Schema.Struct({
  root: Process,
  log: Schema.String,
  shell: Schema.optionalKey(Process),
  host: Schema.optionalKey(Process),
});

/**
 * The Development Copy a QA run started last: the process every other one of it descends from, the
 * log of its output and, once it is up, its Shell and its Host.
 */
export type Started = typeof Started.Type;

const readRecord = Schema.decodeUnknownSync(Schema.fromJsonString(Started));

/** The folder of one QA run, which holds its Data Folder, logs and screenshots. */
export interface RunFolder {
  readonly dataFolder: string;
  readonly shots: string;
  readonly logs: string;
  /** The lock that whoever starts a copy holds meanwhile. */
  readonly starting: string;
  /** The copy started last, also when it has ended; undefined before the first start. */
  readonly started: () => Started | undefined;
  readonly noteStarted: (started: Started) => void;
}

const isIn = (path: string, folder: string): boolean => {
  const below = relative(folder, path);
  return below === "" || (below !== ".." && !below.startsWith(`..${sep}`));
};

const realPathOf = (path: string): string => {
  if (existsSync(path)) {
    return realpathSync.native(path);
  }
  if (lstatSync(path, { throwIfNoEntry: false }) !== undefined) {
    throw new Error(`The link leads to nothing: ${path}`);
  }
  return join(realPathOf(dirname(path)), basename(path));
};

/**
 * The QA run's folder, made where it is missing. Throws, with nothing made, where any of it would lie
 * in the Installed Copy's Data Folder, which is `~/.dmbench`.
 */
export const openRunFolder = (named: string, home = homedir()): RunFolder => {
  const folder = resolve(named);
  const installed = realPathOf(join(home, ".dmbench"));
  const [dataFolder, shots, logs] = [
    join(folder, "data"),
    join(folder, "shots"),
    join(folder, "logs"),
  ];
  const record = join(folder, "started.json");
  const parts = [dataFolder, shots, logs];
  if ([folder, ...parts].some((path) => isIn(realPathOf(path), installed))) {
    throw new Error(`The QA run's folder is in the Installed Copy's Data Folder: ${named}`);
  }
  if (lstatSync(record, { throwIfNoEntry: false })?.isSymbolicLink() === true) {
    throw new Error(`The QA run's record is a link: ${record}`);
  }
  for (const part of parts) {
    mkdirSync(part, { recursive: true, mode: 0o700 });
  }
  return {
    dataFolder,
    shots,
    logs,
    starting: join(folder, "starting.lock"),
    started: () => (existsSync(record) ? readRecord(readFileSync(record, "utf8")) : undefined),
    noteStarted: (started) =>
      replaceFile(record, `${JSON.stringify(started, null, 2)}\n`, `${process.pid}`),
  };
};
