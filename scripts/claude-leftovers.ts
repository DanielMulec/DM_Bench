import {
  HarnessFiles,
  harnessFilesNow,
  newHarnessFiles,
  newHarnessFilesOf,
  removeNewHarnessFilesOf,
} from "@dm-bench/host-program/test-modules";
import { Schema } from "effect";
import { readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { argv, stderr, stdout } from "node:process";
import { parseArgs } from "node:util";

const usage = `What a run leaves in the Harness's own folders, among the user's files.

${basename(argv[1] ?? "")}
  before <state-file>    notes what is there now
  after <state-file> [--folder <working folder>] [--fail-on-new]
                         prints what came since, or what of it is of that working folder
  remove <state-file> --folder <working folder>
                         removes what came since and is of that working folder
What is of a working folder is told by its conversations. Both commands name what may be of it and is
not told so as "not attributed": it is never removed, and --fail-on-new does not count it.`;

const read = Schema.decodeUnknownSync(Schema.fromJsonString(HarnessFiles));

const tell = (what: string, paths: ReadonlyArray<string>) =>
  stdout.write(paths.map((path) => `${what}: ${path}\n`).join(""));

const run = (): number => {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { folder: { type: "string" }, "fail-on-new": { type: "boolean", default: false } },
  });
  const [command, stateFile] = positionals;
  if (stateFile === undefined || positionals.length > 2) {
    throw new Error(usage);
  }
  const before = () => read(readFileSync(stateFile, "utf8"));
  const ofFolder = (folder: string) => {
    const { files, folders, problems, unattributed } = newHarnessFilesOf(before(), folder);
    if (problems.length > 0) {
      throw new Error(problems.join("\n"));
    }
    tell("not attributed", unattributed);
    return [...files, ...folders];
  };
  switch (command) {
    case "before":
      writeFileSync(stateFile, JSON.stringify(harnessFilesNow()), { flag: "wx" });
      return 0;
    case "after": {
      const paths =
        values.folder === undefined ? newHarnessFiles(before()) : ofFolder(values.folder);
      tell("new", paths);
      return values["fail-on-new"] && paths.length > 0 ? 1 : 0;
    }
    case "remove": {
      if (values.folder === undefined) {
        throw new Error(usage);
      }
      const { removed, unattributed } = removeNewHarnessFilesOf(before(), values.folder);
      tell("removed", removed);
      tell("not attributed", unattributed);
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
