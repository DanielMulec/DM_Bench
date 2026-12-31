import {
  HarnessFiles,
  harnessFilesNow,
  newHarnessFiles,
  newHarnessFilesOf,
} from "@dm-bench/host-program/test-modules";
import { Schema } from "effect";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { argv, stderr, stdout } from "node:process";
import { parseArgs } from "node:util";

const usage = `What a run leaves in the Harness's own folders, among the user's files.

${basename(argv[1] ?? "")}
  before <state-file>    notes what is there now
  after <state-file> [--folder <working folder>] [--fail-on-new]
                         prints what came since, or what of it is of that working folder
  remove <state-file> --folder <working folder>
                         removes what came since and is of that working folder`;

const read = Schema.decodeUnknownSync(Schema.fromJsonString(HarnessFiles));

const run = (): number => {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { folder: { type: "string" }, "fail-on-new": { type: "boolean", default: false } },
  });
  const [command, stateFile] = positionals;
  if (stateFile === undefined || positionals.length > 2) {
    throw new Error(usage);
  }
  const added = (folder: string | undefined) => {
    const before = read(readFileSync(stateFile, "utf8"));
    return folder === undefined ? newHarnessFiles(before) : newHarnessFilesOf(before, folder);
  };
  switch (command) {
    case "before":
      writeFileSync(stateFile, JSON.stringify(harnessFilesNow()), { flag: "wx" });
      return 0;
    case "after": {
      const paths = added(values.folder);
      stdout.write(paths.map((path) => `new: ${path}\n`).join(""));
      return values["fail-on-new"] && paths.length > 0 ? 1 : 0;
    }
    case "remove": {
      if (values.folder === undefined) {
        throw new Error(usage);
      }
      for (const path of added(values.folder)) {
        rmSync(path, { recursive: true });
        stdout.write(`removed: ${path}\n`);
      }
      return 0;
    }
    default:
      throw new Error(usage);
  }
};

try {
  process.exitCode = run();
} catch (error) {
  stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 2;
}
