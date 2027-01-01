import { Effect } from "effect";

import {
  ChangedFile,
  ChangedLine,
  ChangeHunk,
  FileLines,
  LinesChanged,
  TurnChangeLines,
} from "../shapes.ts";
import type { SnapshotTaken, TurnChanges } from "../shapes.ts";
import { gitReadingAtMost, textIn } from "./git.ts";
import type { GitFailed, Printed } from "./git.ts";
import { listOf } from "./list.ts";

// The limits of spec 4 (#63): 2,000 lines or 100,000 characters a file, 5 MB an answer.
const linesPerFile = 2000;
const charactersPerFile = 100_000;
const bytesPerAnswer = 5 * 1024 * 1024;
const bytesOfTheAnswerBesideItsLists = 64;
const bytesItsTwoCountsGrowByAtMost = 2 * (String(linesPerFile).length - String(0).length);
// A character takes at most 4 bytes in UTF-8 (https://www.rfc-editor.org/rfc/rfc3629#section-3),
// so this much of a patch holds every line one file's limits keep, with the heads around them.
const bytesOfPatchRead = 4 * charactersPerFile + linesPerFile * 64 + 64 * 1024;
const filesAtOnce = 4;

const binaryFiles = /^Binary files .* differ$/u;
const noEndOfLine = String.raw`\ No newline at end of file`;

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
  | { readonly held: "binary" | "unread" };

interface Reading {
  readonly runs: Array<RunBeingRead>;
  current: RunBeingRead | undefined;
  lines: number;
  characters: number;
}

type Step = "next" | "cut" | "binary" | "unread";

const runOf = (head: RegExpExecArray): RunBeingRead => ({
  oldStart: Number(head[1]),
  newStart: Number(head[3]),
  oldLeft: Number(head[2] ?? "1"),
  newLeft: Number(head[4] ?? "1"),
  lines: [],
});

const isComplete = (run: RunBeingRead) => run.oldLeft === 0 && run.newLeft === 0;

const charactersIn = (text: string) => {
  let count = 0;
  for (const _ of text) {
    count += 1;
  }
  return count;
};

const exceedsTheFileLimits = (reading: Reading, characters: number) =>
  reading.lines + 1 > linesPerFile || reading.characters + characters > charactersPerFile;

const takeLine = (
  reading: Reading,
  run: RunBeingRead,
  sign: ChangedLine["sign"],
  text: string,
): Step => {
  const characters = charactersIn(text) + 1;
  if (exceedsTheFileLimits(reading, characters)) {
    return "cut";
  }
  reading.lines += 1;
  reading.characters += characters;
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
    if (binaryFiles.test(line)) {
      return "binary";
    }
    const head = hunkHead.exec(line);
    reading.current = head === null ? undefined : runOf(head);
    if (reading.current !== undefined) {
      reading.runs.push(reading.current);
    }
    return "next";
  }
  const sign = signOf(line);
  if (sign === undefined) {
    return line === noEndOfLine ? "next" : "unread";
  }
  return takeLine(reading, run, sign, line.slice(1));
};

const cutOf = (reading: Reading): PatchRead => ({
  held: "cut",
  runs: reading.runs.filter((run) => run.lines.length > 0),
});

// A run's head counts its lines on each side, and a patch whose runs do not hold them is not read
// (https://www.gnu.org/software/diffutils/manual/html_node/Detailed-Unified.html). A type change
// prints a patch removing the file, then one adding it (https://git-scm.com/docs/diff-format).
const readPatch = (patch: string, whole: boolean): PatchRead => {
  const printed = patch.split("\n");
  const last = printed.pop();
  if (whole && last !== "") {
    return { held: "unread" };
  }
  const reading: Reading = { runs: [], current: undefined, lines: 0, characters: 0 };
  for (const line of printed) {
    const step = readLine(reading, line);
    if (step === "cut") {
      return cutOf(reading);
    }
    if (step !== "next") {
      return { held: step };
    }
  }
  if (!whole) {
    return cutOf(reading);
  }
  return reading.runs.every(isComplete)
    ? { held: "whole", runs: reading.runs }
    : { held: "unread" };
};

const patchText = ({ out, whole }: Printed): string | undefined => {
  const endOfItsLastWholeLine = whole ? out.length : out.lastIndexOf(0x0a) + 1;
  return textIn(out.subarray(0, endOfItsLastWholeLine));
};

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

// A literal pathspec names a file and all under a folder of that name, as a Turn may have put in
// its place (https://git-scm.com/docs/gitglossary#Documentation/gitglossary.txt-exclude); `top`
// makes `diff-tree` read it from the repository's top, from which it prints paths.
const onlyTheFile = (path: string) => [`:(top,literal)${path}`, `:(top,literal,exclude)${path}/`];

// A binary file in the list has no counts (#63).
const withoutLines = (path: string, held: "binary" | "leftOut" | "unread") =>
  new FileLines({ path, hunks: [], held });

const notRead = (held: "binary" | "unread", file: ChangedFile, patch: object) =>
  held === "binary"
    ? Effect.succeed(withoutLines(file.path, "binary"))
    : Effect.as(
        Effect.logWarning("Git printed a patch DM Bench cannot read.", patch),
        withoutLines(file.path, "unread"),
      );

const linesOfFile = (folder: string, between: ReadonlyArray<string>, file: ChangedFile) =>
  Effect.gen(function* () {
    if (file.lines === null) {
      return withoutLines(file.path, "binary");
    }
    const args = [...patchOptions, ...between, "--", ...onlyTheFile(file.path)];
    const printed = yield* gitReadingAtMost(folder, args, bytesOfPatchRead);
    const text = patchText(printed);
    const read: PatchRead =
      text === undefined ? { held: "unread" } : readPatch(text, printed.whole);
    const counted = file.lines.added + file.lines.removed;
    if (!("runs" in read)) {
      return yield* notRead(read.held, file, { args, text });
    }
    if (read.held === "whole" && counted > 0 && read.runs.length === 0) {
      return yield* notRead("unread", file, { args, text });
    }
    const hunks = read.runs.map(
      ({ lines, newStart, oldStart }) => new ChangeHunk({ oldStart, newStart, lines }),
    );
    return new FileLines({ path: file.path, hunks, held: read.held });
  });

const encodedBytesOf = (file: FileLines) => Buffer.byteLength(JSON.stringify(file)) + 1;

// An answer is cut at 5 MB, and the files after that come without lines (#63).
const answerWithin = (changes: TurnChanges, leftOut: ReadonlyArray<FileLines>) => {
  let bytes = leftOut.reduce(
    (sum, file) => sum + encodedBytesOf(file) + bytesItsTwoCountsGrowByAtMost,
    bytesOfTheAnswerBesideItsLists + Buffer.byteLength(JSON.stringify(changes)),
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

const linesOfEach = <E>(
  changes: TurnChanges,
  linesOf: (file: ChangedFile) => Effect.Effect<FileLines, E>,
) =>
  Effect.gen(function* () {
    const { files } = changes;
    const leftOut = files.map((file) =>
      withoutLines(file.path, file.lines === null ? "binary" : "leftOut"),
    );
    const answer = answerWithin(changes, leftOut);
    const held: Array<FileLines> = [];
    for (let at = 0; at < files.length; at += filesAtOnce) {
      const without = leftOut.slice(at, at + filesAtOnce);
      const read: ReadonlyArray<FileLines> = answer.full()
        ? without
        : yield* Effect.forEach(files.slice(at, at + filesAtOnce), linesOf, {
            concurrency: filesAtOnce,
          });
      held.push(...read.map((file, offset) => answer.keep(file, without[offset] ?? file)));
    }
    return held;
  });

export const linesBetween = (
  folder: string,
  before: SnapshotTaken,
  after: SnapshotTaken,
  changes: TurnChanges,
) =>
  Effect.map(
    linesOfEach(changes, (file) =>
      linesOfFile(folder, [before.commit, after.commit], file).pipe(
        Effect.catchTag("GitFailed", (failed) =>
          Effect.as(
            Effect.logWarning("The lines of a file a Turn changed could not be read.", failed),
            withoutLines(file.path, "unread"),
          ),
        ),
      ),
    ),
    (files) => new TurnChangeLines({ changes, files }),
  );

const countedFrom = ({ held, hunks }: FileLines) => {
  if (held === "binary") {
    return null;
  }
  const signs = hunks.flatMap(({ lines }) => lines.map(({ sign }) => sign));
  return new LinesChanged({
    added: signs.filter((sign) => sign === "+").length,
    removed: signs.filter((sign) => sign === "-").length,
  });
};

export const linesCountedBetween = (
  folder: string,
  before: SnapshotTaken,
  after: SnapshotTaken,
  uncounted: TurnChanges,
): Effect.Effect<TurnChangeLines, GitFailed> =>
  Effect.map(
    linesOfEach(uncounted, (file) => linesOfFile(folder, [before.commit, after.commit], file)),
    (files) => {
      const counted = uncounted.files.map(({ change, path }, at) => {
        const read = files[at];
        return new ChangedFile({
          path,
          change,
          lines: read === undefined ? null : countedFrom(read),
        });
      });
      return new TurnChangeLines({ changes: listOf(counted, uncounted.fileCount), files });
    },
  );
