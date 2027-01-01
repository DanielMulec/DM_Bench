import { Schema } from "effect";
import { readFileSync, realpathSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";

import { replaceFile } from "../replace-file.ts";
import { ranTooLong } from "../run-to-end.ts";
import { guardFile } from "./guard.ts";

const Mutation = Schema.Struct({
  name: Schema.NonEmptyString,
  file: Schema.NonEmptyString,
  old: Schema.NonEmptyString,
  new: Schema.String,
});

/** One way to break a file: `old`, which stands in it exactly once, becomes `new`. */
export type Mutation = typeof Mutation.Type;

const decode = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.NonEmptyArray(Mutation)));

/** The mutations of a list; throws where it has another shape or none. */
export const readMutations = (list: string): ReadonlyArray<Mutation> =>
  decode(readFileSync(list, "utf8"));

const timesIn = (content: Buffer, sought: Buffer): number => {
  let times = 0;
  for (let at = content.indexOf(sought); at !== -1; at = content.indexOf(sought, at + 1)) {
    times += 1;
  }
  return times;
};

const leadsOutOf = (root: string, path: string): boolean => {
  const below = relative(root, path);
  return below === ".." || below.startsWith(`..${sep}`) || isAbsolute(below);
};

const fileIn = (root: string, file: string): string => {
  const named = resolve(root, file);
  const path = leadsOutOf(root, named) ? undefined : realpathSync(named);
  if (path === undefined || leadsOutOf(realpathSync(root), path)) {
    throw new Error(`${file} is outside this checkout`);
  }
  return path;
};

const bytesToBreak = ({ file, new: changed, old }: Mutation, root: string) => {
  const path = fileIn(root, file);
  if (old === changed) {
    throw new Error("the new text is the old one");
  }
  const [before, sought] = [readFileSync(path), Buffer.from(old)];
  const times = timesIn(before, sought);
  if (times !== 1) {
    throw new Error(`the old text is ${times} times in ${file}, not once`);
  }
  const at = before.indexOf(sought);
  const broken = Buffer.concat([
    before.subarray(0, at),
    Buffer.from(changed),
    before.subarray(at + sought.length),
  ]);
  return { path, before, broken };
};

const reasonOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** Why mutations cannot be made in the files under `root`, a line for each such one. */
export const problemsOf = (
  mutations: ReadonlyArray<Mutation>,
  root: string,
): ReadonlyArray<string> =>
  mutations.flatMap((mutation) => {
    try {
      bytesToBreak(mutation, root);
      return [];
    } catch (error) {
      return [`"${mutation.name}": ${reasonOf(error)}`];
    }
  });

export type Outcome = "KILLED" | "SURVIVED" | "ERROR";

// A shell gives 126 and 127 for a command that cannot run, and 128 and more for one a signal
// ended: https://pubs.opengroup.org/onlinepubs/9799919799/utilities/V3_chap02.html#tag_19_08_02
const outcomeOf = (exitCode: number): Outcome => {
  if (exitCode === 0) {
    return "SURVIVED";
  }
  return exitCode === ranTooLong || exitCode >= 126 ? "ERROR" : "KILLED";
};

const breakUnderGuard = async (mutation: Mutation, root: string) => {
  const { before, broken, path } = bytesToBreak(mutation, root);
  const guard = await guardFile(path, before, broken);
  try {
    if (!readFileSync(path).equals(before)) {
      throw new Error(`${mutation.file} was changed meanwhile`);
    }
    replaceFile(path, broken, guard.writer);
  } catch (error) {
    await guard.disarm();
    throw error;
  }
  return { path, before, guard };
};

/**
 * Runs the tests with the mutation in place and puts the file back however that ends. One that can no
 * longer be made is an ERROR, told to `tell`. Throws where the file could not be put back: its guard
 * does that once this process has ended.
 */
export const tryMutation = async (
  mutation: Mutation,
  root: string,
  runTests: () => Promise<number>,
  tell: (problem: string) => void,
): Promise<Outcome> => {
  const made = await breakUnderGuard(mutation, root).catch((error: unknown) => {
    tell(`"${mutation.name}": ${reasonOf(error)}`);
  });
  if (made === undefined) {
    return "ERROR";
  }
  const { before, guard, path } = made;
  try {
    return outcomeOf(await runTests());
  } finally {
    replaceFile(path, before, guard.writer);
    await guard.disarm();
  }
};
