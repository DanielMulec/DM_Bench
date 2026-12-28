import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { logFileNames, startLogFile } from "./log-file.ts";

describe("the log file in the Data Folder", () => {
  let dataFolder = "";
  let troubles: Array<string> = [];
  const trouble = (line: string) => troubles.push(line);
  const read = (name: string) => readFileSync(join(dataFolder, name), "utf8");
  const blockLogRotation = () => {
    mkdirSync(join(dataFolder, logFileNames.previous));
    writeFileSync(join(dataFolder, logFileNames.previous, "inside"), "");
  };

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
    expect(log.startProblems).toEqual([]);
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
    blockLogRotation();
    writeFileSync(join(dataFolder, logFileNames.current), "first run\n");

    const log = startLogFile(dataFolder, trouble);
    log.write("second run\n");

    expect(read(logFileNames.current)).toBe("first run\nsecond run\n");
    expect(log.file).toBe(join(dataFolder, logFileNames.current));
    expect(log.startProblems).toEqual([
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
    expect(log.startProblems).toEqual([expect.stringContaining("no log is kept")]);
  });

  it("keeps a start going with no log, and without waiting, when the file is a named pipe", () => {
    blockLogRotation();
    execFileSync("mkfifo", [join(dataFolder, logFileNames.current)], {
      timeout: 10_000,
      killSignal: "SIGKILL",
    });
    const startInAChild = [
      `const { startLogFile } = await import(${JSON.stringify(pathToFileURL(join(import.meta.dirname, "log-file.ts")).href)});`,
      `const log = startLogFile(${JSON.stringify(dataFolder)}, () => {});`,
      "console.log(JSON.stringify({ file: log.file ?? null, startProblems: log.startProblems }));",
    ].join("\n");

    const told: unknown = JSON.parse(
      execFileSync(process.execPath, ["--input-type=module", "-e", startInAChild], {
        encoding: "utf8",
        timeout: 10_000,
        killSignal: "SIGKILL",
      }),
    );

    expect(told).toEqual({
      file: null,
      startProblems: [
        expect.stringContaining("the log of the run before stays in"),
        expect.stringContaining("no log is kept"),
      ],
    });
  });

  it("keeps a start going with no log when the file is a folder", () => {
    blockLogRotation();
    mkdirSync(join(dataFolder, logFileNames.current));

    const log = startLogFile(dataFolder, trouble);
    log.write("a line\n");

    expect(log.file).toBeUndefined();
    expect(log.startProblems.at(-1)).toContain("no log is kept");
  });

  it("writes into no file a link names", () => {
    blockLogRotation();
    const outside = mkdtempSync(join(tmpdir(), "dm-bench-log-file-outside-"));
    try {
      writeFileSync(join(outside, "target"), "untouched\n");
      symlinkSync(join(outside, "target"), join(dataFolder, logFileNames.current));

      const log = startLogFile(dataFolder, trouble);
      log.write("a line\n");

      expect(log.file).toBeUndefined();
      expect(log.startProblems.at(-1)).toContain("no log is kept");
      expect(readFileSync(join(outside, "target"), "utf8")).toBe("untouched\n");
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
});
