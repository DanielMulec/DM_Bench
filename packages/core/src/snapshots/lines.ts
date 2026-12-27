import { Effect } from "effect";

import { ChangedLine, ChangeHunk, FileLines, TurnChangeLines } from "../shapes.ts";
import type { ChangedFile, SnapshotTaken } from "../shapes.ts";
import { gitReadingAtMost } from "./git.ts";

// The limits of spec 4 (#63): 2,000 lines or 100,000 characters a file, 5 MB an answer.
const linesPerFile = 2000;
const charactersPerFile = 100_000;
const bytesPerAnswer = 5 * 1024 * 1024;
const bytesOfTheAnswerBesideItsFiles = 64;
// A character takes at most 4 bytes in UTF-8 (https://www.rfc-editor.org/rfc/rfc3629#section-3),
// so this much of a patch holds every line one file's limits keep, with the heads around them.
const bytesOfPatchRead = 4 * charactersPerFile + linesPerFile * 64 + 64 * 1024;
const filesAtOnce = 4;

const hunkHead = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/u;

const signOf = (printed: string): ChangedLine["sign"] | undefined => {
  switch (printed[0]) {
    case " ":
      return " ";
    case "+":
      return "+";
    case "-":
      return "-";
    default:
      return undefined;
  }
};

interface RunBeingRead {
  readonly oldStart: number;
  readonly newStart: number;
  oldLeft: number;
  newLeft: number;
  readonly lines: Array<ChangedLine>;
}

type PatchRead =
  | { readonly held: "whole" | "cut"; readonly runs: ReadonlyArray<RunBeingRead> }
  | { readonly held: "unread" };

interface Reading {
  readonly runs: Array<RunBeingRead>;
  current: RunBeingRead | undefined;
  lines: number;
  characters: number;
}

type Step = "next" | "cut" | "unread";

const runOf = (head: RegExpExecArray): RunBeingRead => ({
  oldStart: Number(head[1]),
  newStart: Number(head[3]),
  oldLeft: Number(head[2] ?? "1"),
  newLeft: Number(head[4] ?? "1"),
  lines: [],
});

const isComplete = (run: RunBeingRead) => run.oldLeft === 0 && run.newLeft === 0;

const passesTheFileLimits = (reading: Reading, text: string) =>
  reading.lines + 1 > linesPerFile || reading.characters + text.length + 1 > charactersPerFile;

const takeLine = (
  reading: Reading,
  run: RunBeingRead,
  sign: ChangedLine["sign"],
  text: string,
): Step => {
  if (passesTheFileLimits(reading, text)) {
    return "cut";
  }
  reading.lines += 1;
  reading.characters += text.length + 1;
  run.lines.push(new ChangedLine({ sign, text }));
  run.oldLeft -= sign === "+" ? 0 : 1;
  run.newLeft -= sign === "-" ? 0 : 1;
  return run.oldLeft >= 0 && run.newLeft >= 0 ? "next" : "unread";
};

// A line between runs is a head of the patch; a line in a run has its sign, or is `\`, which
// marks a missing end of line (https://www.gnu.org/software/diffutils/manual/html_node/Incomplete-Lines.html).
const readLine = (reading: Reading, line: string): Step => {
  const run = reading.current;
  if (run === undefined || isComplete(run)) {
    const head = hunkHead.exec(line);
    reading.current = head === null ? undefined : runOf(head);
    if (reading.current !== undefined) {
      reading.runs.push(reading.current);
    }
    return "next";
  }
  const sign = signOf(line);
  if (sign === undefined) {
    return line.startsWith("\\") ? "next" : "unread";
  }
  return takeLine(reading, run, sign, line.slice(1));
};

const cutOf = (reading: Reading): PatchRead => ({
  held: "cut",
  runs: reading.runs.filter((run) => run.lines.length > 0),
});

// A run's head counts its lines on each side
// (https://www.gnu.org/software/diffutils/manual/html_node/Detailed-Unified.html), and a patch
// whose runs do not hold them is not read. A type change prints a patch that removes the file
// and one that adds it (https://git-scm.com/docs/diff-format), whose runs follow each other.
const readPatch = (patch: string, whole: boolean): PatchRead => {
  const printed = patch.split("\n");
  const last = printed.pop();
  if (whole && last !== "") {
    return { held: "unread" };
  }
  const reading: Reading = { runs: [], current: undefined, lines: 0, characters: 0 };
  for (const line of printed) {
    const step = readLine(reading, line);
    if (step !== "next") {
      return step === "cut" ? cutOf(reading) : { held: "unread" };
    }
  }
  if (!whole) {
    return cutOf(reading);
  }
  return reading.runs.every(isComplete)
    ? { held: "whole", runs: reading.runs }
    : { held: "unread" };
};

const isBinaryPatch = (patch: string) => /^Binary files .* differ$/mu.test(patch);

// A blank line kept as it was prints as a space, not as nothing
// (https://git-scm.com/docs/git-config#Documentation/git-config.txt-diffsuppressBlankEmpty).
const patchOptions = [
  "-c",
  "diff.suppressBlankEmpty=false",
  "diff-tree",
  "-r",
  "-p",
  "--no-renames",
  "--no-ext-diff",
  "--no-textconv",
  "--no-color",
  "--unified=3",
];

// A literal pathspec names a file and everything under a folder of that name, as a Turn may
// have put in the file's place (https://git-scm.com/docs/gitglossary#Documentation/gitglossary.txt-exclude);
// `diff-tree` prints a path from the repository's top, and reads a pathspec from the folder
// it runs in unless it says `top`.
const onlyTheFile = (path: string) => [`:(top,literal)${path}`, `:(top,literal,exclude)${path}/`];

// A binary file in the list has no counts (#63).
const withoutLines = (path: string, held: "binary" | "leftOut" | "unread") =>
  new FileLines({ path, hunks: [], held });

const linesOfFile = (folder: string, between: ReadonlyArray<string>, file: ChangedFile) =>
  Effect.gen(function* () {
    if (file.lines === null) {
      return withoutLines(file.path, "binary");
    }
    const args = [...patchOptions, ...between, "--", ...onlyTheFile(file.path)];
    const { printed, whole } = yield* gitReadingAtMost(folder, args, bytesOfPatchRead);
    if (isBinaryPatch(printed)) {
      return withoutLines(file.path, "binary");
    }
    const read = readPatch(printed, whole);
    if (read.held === "unread") {
      yield* Effect.logWarning("Git printed a patch DM Bench cannot read.", { args, printed });
      return withoutLines(file.path, "unread");
    }
    const hunks = read.runs.map(
      ({ lines, newStart, oldStart }) => new ChangeHunk({ oldStart, newStart, lines }),
    );
    return new FileLines({ path: file.path, hunks, held: read.held });
  }).pipe(
    Effect.catchTag("GitFailed", (failed) =>
      Effect.as(
        Effect.logWarning("The lines of a file a Turn changed could not be read.", failed),
        withoutLines(file.path, "unread"),
      ),
    ),
  );

const encodedBytesOf = (file: FileLines) => Buffer.byteLength(JSON.stringify(file)) + 1;

// An answer is cut at 5 MB, and the files after that come without lines (#63).
const answerWithin = (leftOut: ReadonlyArray<FileLines>) => {
  let bytes = leftOut.reduce(
    (sum, file) => sum + encodedBytesOf(file),
    bytesOfTheAnswerBesideItsFiles,
  );
  let full = false;
  return {
    full: () => full,
    keep: (file: FileLines, without: FileLines): FileLines => {
      const more = encodedBytesOf(file) - encodedBytesOf(without);
      full ||= bytes + more > bytesPerAnswer;
      if (full) {
        return without;
      }
      bytes += more;
      return file;
    },
  };
};

/**
 * The lines of each listed file from the Snapshot `before` to the Snapshot `after`, in the
 * list's order, cut at the limits for a file and, in its encoding, for the whole answer.
 */
export const linesBetween = (
  folder: string,
  before: SnapshotTaken,
  after: SnapshotTaken,
  files: ReadonlyArray<ChangedFile>,
) =>
  Effect.gen(function* () {
    const between = [before.commit, after.commit];
    const leftOut = files.map((file) =>
      withoutLines(file.path, file.lines === null ? "binary" : "leftOut"),
    );
    const answer = answerWithin(leftOut);
    const held: Array<FileLines> = [];
    for (let at = 0; at < files.length; at += filesAtOnce) {
      const without = leftOut.slice(at, at + filesAtOnce);
      const read: ReadonlyArray<FileLines> = answer.full()
        ? without
        : yield* Effect.forEach(
            files.slice(at, at + filesAtOnce),
            (file) => linesOfFile(folder, between, file),
            { concurrency: filesAtOnce },
          );
      held.push(...read.map((file, offset) => answer.keep(file, without[offset] ?? file)));
    }
    return new TurnChangeLines({ files: held });
  });
