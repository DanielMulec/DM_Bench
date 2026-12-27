import { Effect } from "effect";

import { ChangedLine, ChangeHunk, FileLines, TurnChangeLines } from "../shapes.ts";
import type { ChangedFile, FileLinesHeld, SnapshotTaken } from "../shapes.ts";
import { git } from "./git.ts";

// The limits of spec 4 (#63): 2,000 lines or 100,000 characters a file, 5 MB an answer.
const linesPerFile = 2000;
const charactersPerFile = 100_000;
const bytesPerAnswer = 5 * 1024 * 1024;
const bytesOfEncodingPerLine = 24;
const filesAtOnce = 4;

const hunkHead = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/u;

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
  readonly lines: Array<ChangedLine>;
}

// A type change prints a patch that removes the file and one that adds it
// (https://git-scm.com/docs/diff-format#_generating_patch_text_with_p); their runs follow
// each other.
const runsOfPatchCutAtTheFileLimits = (
  patch: string,
): { readonly runs: Array<RunBeingRead>; readonly cut: boolean } => {
  const runs: Array<RunBeingRead> = [];
  let current: RunBeingRead | undefined;
  let lines = 0;
  let characters = 0;
  for (const printed of patch.split("\n")) {
    const head = hunkHead.exec(printed);
    if (head !== null) {
      current = { oldStart: Number(head[1]), newStart: Number(head[2]), lines: [] };
      runs.push(current);
      continue;
    }
    const sign = signOf(printed);
    if (current === undefined || sign === undefined) {
      if (printed.startsWith("diff --git ")) {
        current = undefined;
      }
      continue;
    }
    const text = printed.slice(1);
    if (lines + 1 > linesPerFile || characters + text.length + 1 > charactersPerFile) {
      return { runs: runs.filter((run) => run.lines.length > 0), cut: true };
    }
    lines += 1;
    characters += text.length + 1;
    current.lines.push(new ChangedLine({ sign, text }));
  }
  return { runs, cut: false };
};

const isBinaryPatch = (patch: string) => /^Binary files .* differ$/mu.test(patch);

const patchOptions = [
  "-r",
  "-p",
  "--no-renames",
  "--no-ext-diff",
  "--no-textconv",
  "--no-color",
  "--unified=3",
];

const withoutLines = (path: string, held: "binary" | "leftOut") =>
  new FileLines({ path, hunks: [], held });

const linesOfFile = (folder: string, between: ReadonlyArray<string>, file: ChangedFile) =>
  Effect.gen(function* () {
    if (file.lines === null) {
      return withoutLines(file.path, "binary");
    }
    // `diff-tree` prints a path from the repository's top, and reads a pathspec from the
    // folder it runs in unless it says `top` (https://git-scm.com/docs/gitglossary#Documentation/gitglossary.txt-aiddefpathspecapathspec).
    const pathspec = `:(top,literal)${file.path}`;
    const patch = yield* git(folder, ["diff-tree", ...patchOptions, ...between, "--", pathspec]);
    if (isBinaryPatch(patch)) {
      return withoutLines(file.path, "binary");
    }
    const { cut, runs } = runsOfPatchCutAtTheFileLimits(patch);
    const held: FileLinesHeld = cut ? "cut" : "whole";
    return new FileLines({ path: file.path, hunks: runs.map((run) => new ChangeHunk(run)), held });
  }).pipe(
    Effect.catchTag("GitFailed", (failed) =>
      Effect.as(
        Effect.logWarning("The lines of a file a Turn changed could not be read.", failed),
        new FileLines({ path: file.path, hunks: [], held: "cut" }),
      ),
    ),
  );

const bytesOf = (file: FileLines) =>
  file.hunks
    .flatMap((hunk) => hunk.lines)
    .reduce((sum, line) => sum + Buffer.byteLength(line.text) + bytesOfEncodingPerLine, 0);

/**
 * The lines of each listed file from the Snapshot `before` to the Snapshot `after`, in the
 * list's order, cut at the limits for a file and for the whole answer.
 */
export const linesBetween = (
  folder: string,
  before: SnapshotTaken,
  after: SnapshotTaken,
  files: ReadonlyArray<ChangedFile>,
) =>
  Effect.gen(function* () {
    const between = [before.commit, after.commit];
    const held: Array<FileLines> = [];
    let bytes = 0;
    for (let at = 0; at < files.length; at += filesAtOnce) {
      const batch = files.slice(at, at + filesAtOnce);
      const read =
        bytes > bytesPerAnswer
          ? batch.map((file) => withoutLines(file.path, file.lines === null ? "binary" : "leftOut"))
          : yield* Effect.forEach(batch, (file) => linesOfFile(folder, between, file), {
              concurrency: filesAtOnce,
            });
      for (const file of read) {
        bytes += bytesOf(file);
        const fits = bytes <= bytesPerAnswer || file.held === "binary";
        held.push(fits ? file : withoutLines(file.path, "leftOut"));
      }
    }
    return new TurnChangeLines({ files: held });
  });
