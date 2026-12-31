import { Schema } from "effect";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative, resolve, sep } from "node:path";

const Process = Schema.Struct({
  pid: Schema.Int,
  started: Schema.String,
  command: Schema.String,
});

const Started = Schema.Struct({
  root: Process,
  log: Schema.String,
  shell: Schema.optionalKey(Schema.Int),
});

/**
 * The Development Copy a QA run started last: the process every other one of it descends from, the
 * log of its output and, once that is known, the id of its Shell's process.
 */
export type Started = typeof Started.Type;

const readRecord = Schema.decodeUnknownSync(Schema.fromJsonString(Started));

/** The folder of one QA run, which holds its Data Folder, logs and screenshots. */
export interface RunFolder {
  readonly dataFolder: string;
  readonly shots: string;
  readonly logs: string;
  /** The copy started last, also when it has ended; undefined before the first start. */
  readonly started: () => Started | undefined;
  readonly noteStarted: (started: Started) => void;
}

const isIn = (path: string, folder: string): boolean => {
  const below = relative(folder, path);
  return below === "" || (below !== ".." && !below.startsWith(`..${sep}`));
};

/**
 * The QA run's folder, made where it is missing. Throws where its Data Folder would lie in the
 * Installed Copy's, which is `~/.dmbench`.
 */
export const openRunFolder = (named: string, home = homedir()): RunFolder => {
  const folder = resolve(named);
  const installed = join(home, ".dmbench");
  const refuseInstalled = (path: string) => {
    if (isIn(path, existsSync(installed) ? realpathSync(installed) : installed)) {
      throw new Error(`The QA run's folder is in the Installed Copy's Data Folder: ${named}`);
    }
  };
  refuseInstalled(folder);
  const own = (name: string) => {
    const path = join(folder, name);
    mkdirSync(path, { recursive: true, mode: 0o700 });
    refuseInstalled(realpathSync(path));
    return path;
  };
  const record = join(folder, "started.json");
  return {
    dataFolder: own("data"),
    shots: own("shots"),
    logs: own("logs"),
    started: () => (existsSync(record) ? readRecord(readFileSync(record, "utf8")) : undefined),
    noteStarted: (started) => writeFileSync(record, `${JSON.stringify(started, null, 2)}\n`),
  };
};
