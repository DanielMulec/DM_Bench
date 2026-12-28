import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { logFileNames, startLogFile } from "./log-file.ts";

describe("the log file in the Data Folder", () => {
  let dataFolder = "";
  let troubles: Array<string> = [];
  const trouble = (line: string) => troubles.push(line);
  const read = (name: string) => readFileSync(join(dataFolder, name), "utf8");

  beforeEach(() => {
    dataFolder = mkdtempSync(join(tmpdir(), "dm-bench-log-file-"));
    troubles = [];
  });

  afterEach(() => {
    rmSync(dataFolder, { recursive: true, force: true });
  });

  it("holds what is written, for the user alone, on a first start", () => {
    const log = startLogFile(dataFolder, trouble);
    log.write("DM Bench Shell: a line\n");
    log.write(Buffer.from("DM Bench Host: a line\n"));

    expect(log.file).toBe(join(dataFolder, logFileNames.current));
    expect(read(logFileNames.current)).toBe("DM Bench Shell: a line\nDM Bench Host: a line\n");
    expect(statSync(join(dataFolder, logFileNames.current)).mode & 0o777).toBe(0o600);
    expect(readdirSync(dataFolder)).toEqual([logFileNames.current]);
    expect(troubles).toEqual([]);
  });

  it("keeps the run before's file under the second name and lets the older one go", () => {
    startLogFile(dataFolder, trouble).write("first run\n");
    startLogFile(dataFolder, trouble).write("second run\n");
    startLogFile(dataFolder, trouble).write("third run\n");

    expect(read(logFileNames.current)).toBe("third run\n");
    expect(read(logFileNames.previous)).toBe("second run\n");
    expect(readdirSync(dataFolder).toSorted()).toEqual(
      [logFileNames.current, logFileNames.previous].toSorted(),
    );
    expect(troubles).toEqual([]);
  });

  it("keeps a start going when the run before's file cannot be moved, and appends to it", () => {
    mkdirSync(join(dataFolder, logFileNames.previous));
    writeFileSync(join(dataFolder, logFileNames.previous, "inside"), "");
    writeFileSync(join(dataFolder, logFileNames.current), "first run\n");

    startLogFile(dataFolder, trouble).write("second run\n");

    expect(read(logFileNames.current)).toBe("first run\nsecond run\n");
    expect(troubles).toEqual([
      expect.stringContaining(
        `the log of the run before stays in ${join(dataFolder, logFileNames.current)}`,
      ),
    ]);
  });

  it("keeps a start going with no log when the file cannot be opened", () => {
    const missing = join(dataFolder, "not-there");

    const log = startLogFile(missing, trouble);
    log.write("a line\n");

    expect(log.file).toBeUndefined();
    expect(troubles).toEqual([expect.stringContaining("no log is kept")]);
  });

  it("keeps a start going with no log, and without waiting, when the file is a named pipe", () => {
    mkdirSync(join(dataFolder, logFileNames.previous));
    writeFileSync(join(dataFolder, logFileNames.previous, "inside"), "");
    execFileSync("mkfifo", [join(dataFolder, logFileNames.current)]);

    const log = startLogFile(dataFolder, trouble);
    log.write("a line\n");

    expect(log.file).toBeUndefined();
    expect(troubles).toEqual([
      expect.stringContaining("the log of the run before stays in"),
      expect.stringContaining("no log is kept"),
    ]);
  });

  it("keeps a start going with no log when the file is a folder", () => {
    mkdirSync(join(dataFolder, logFileNames.previous));
    writeFileSync(join(dataFolder, logFileNames.previous, "inside"), "");
    mkdirSync(join(dataFolder, logFileNames.current));

    const log = startLogFile(dataFolder, trouble);
    log.write("a line\n");

    expect(log.file).toBeUndefined();
    expect(troubles.at(-1)).toContain("no log is kept");
  });
});
