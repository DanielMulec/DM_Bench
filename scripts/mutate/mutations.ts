import { Schema } from "effect";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";

import { ranTooLong } from "../run-to-end.ts";

const Mutation = Schema.Struct({
  name: Schema.NonEmptyString,
  file: Schema.NonEmptyString,
  old: Schema.NonEmptyString,
  new: Schema.String,
});

/** One way to break a file: `old`, which stands in it exactly once, becomes `new`. */
export type Mutation = typeof Mutation.Type;

const decode = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.NonEmptyArray(Mutation)));

const problemOf = ({ file, name, new: changed, old }: Mutation, root: string) => {
  const path = relative(root, resolve(root, file));
  if (path.startsWith("..") || isAbsolute(path)) {
    return `"${name}": ${file} is outside this checkout`;
  }
  if (old === changed) {
    return `"${name}": the new text is the old one`;
  }
  const found = readFileSync(resolve(root, file), "utf8").split(old).length - 1;
  return found === 1 ? undefined : `"${name}": the old text is ${found} times in ${file}, not once`;
};

/** The mutations of a list; throws, naming each, where one cannot be made in the files under `root`. */
export const readMutations = (list: string, root: string): ReadonlyArray<Mutation> => {
  const mutations = decode(readFileSync(list, "utf8"));
  const problems = mutations.flatMap((mutation) => problemOf(mutation, root) ?? []);
  if (problems.length > 0) {
    throw new Error(problems.join("\n"));
  }
  return mutations;
};

export type Outcome = "KILLED" | "SURVIVED" | "ERROR";

// A shell gives 126 and 127 for a command that cannot run, and 128 and more for one a signal
// ended: https://pubs.opengroup.org/onlinepubs/9799919799/utilities/V3_chap02.html#tag_19_08_02
const outcomeOf = (exitCode: number): Outcome => {
  if (exitCode === 0) {
    return "SURVIVED";
  }
  return exitCode === ranTooLong || exitCode >= 126 ? "ERROR" : "KILLED";
};

const restoreOnceThisProcessIsGone = (
  path: string,
  before: Buffer,
  broken: Buffer,
): (() => void) => {
  const kept = mkdtempSync(join(tmpdir(), "dm-bench-mutate-"));
  writeFileSync(join(kept, "before"), before);
  writeFileSync(join(kept, "broken"), broken);
  const guard = spawn(
    process.execPath,
    [join(import.meta.dirname, "restore-guard.ts"), path, kept],
    { detached: true, stdio: ["pipe", "ignore", "ignore"] },
  );
  if (guard.pid === undefined) {
    throw new Error("The process that would put the file back did not start.");
  }
  guard.unref();
  return () => guard.stdin.end();
};

/** Runs the tests with the mutation in place, and puts the file back however that ends. */
export const tryMutation = async (
  { file, new: changed, old }: Mutation,
  root: string,
  runTests: () => Promise<number>,
): Promise<Outcome> => {
  const path = resolve(root, file);
  const before = readFileSync(path);
  const broken = Buffer.from(before.toString("utf8").split(old).join(changed));
  const letGuardGo = restoreOnceThisProcessIsGone(path, before, broken);
  try {
    writeFileSync(path, broken);
    return outcomeOf(await runTests());
  } finally {
    writeFileSync(path, before);
    letGuardGo();
  }
};
