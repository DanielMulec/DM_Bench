import { ChangedLine, ChangeHunk, FileChange } from "@dm-bench/core/shapes";
import { Option, Schema } from "effect";

import { cutText } from "./permission-detail.ts";

/**
 * The most text of a change's lines a permission holds, in UTF-16 code units, as with its
 * detail: a file write's content can be megabytes, and the request travels to every Client
 * and is saved in the Session Record.
 */
export const changeLimit = 10_000;

const editSideLimit = Math.floor(changeLimit / 2);

const largestPairsCompared = 1_000_000;

const within = (
  lines: ReadonlyArray<ChangedLine>,
  limit: number,
): { readonly lines: ReadonlyArray<ChangedLine>; readonly cut: boolean } => {
  const kept: Array<ChangedLine> = [];
  let used = 0;
  for (const line of lines) {
    const left = limit - used;
    if (line.text.length + 1 > left) {
      if (kept.length === 0 && left > 1) {
        kept.push(new ChangedLine({ sign: line.sign, text: cutText(line.text, left - 1, "…") }));
      }
      return { lines: kept, cut: true };
    }
    kept.push(line);
    used += line.text.length + 1;
  }
  return { lines: kept, cut: false };
};

const signed = (sign: ChangedLine["sign"], texts: ReadonlyArray<string>) =>
  texts.map((text) => new ChangedLine({ sign, text }));

const linesOf = (text: string): ReadonlyArray<string> =>
  text === "" ? [] : text.replace(/\r?\n$/u, "").split(/\r?\n/u);

const countOf = (lines: ReadonlyArray<ChangedLine>, sign: ChangedLine["sign"]) =>
  lines.filter((line) => line.sign === sign).length;

const longestSharedFromTable = (
  a: ReadonlyArray<string>,
  b: ReadonlyArray<string>,
): ReadonlyArray<ReadonlyArray<number>> => {
  const table = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    const row = table[i] ?? [];
    const below = table[i + 1] ?? [];
    for (let j = b.length - 1; j >= 0; j--) {
      row[j] = a[i] === b[j] ? (below[j + 1] ?? 0) + 1 : Math.max(below[j] ?? 0, row[j + 1] ?? 0);
    }
  }
  return table;
};

const lineDiff = (
  a: ReadonlyArray<string>,
  b: ReadonlyArray<string>,
): ReadonlyArray<ChangedLine> => {
  if (a.length * b.length > largestPairsCompared) {
    return [...signed("-", a), ...signed("+", b)];
  }
  const shared = longestSharedFromTable(a, b);
  const removesFirst = (i: number, j: number) =>
    j >= b.length || (shared[i + 1]?.[j] ?? 0) >= (shared[i]?.[j + 1] ?? 0);
  const lines: Array<ChangedLine> = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      lines.push(new ChangedLine({ sign: " ", text: a[i] ?? "" }));
      i++;
      j++;
    } else if (i < a.length && removesFirst(i, j)) {
      lines.push(new ChangedLine({ sign: "-", text: a[i] ?? "" }));
      i++;
    } else {
      lines.push(new ChangedLine({ sign: "+", text: b[j] ?? "" }));
      j++;
    }
  }
  return lines;
};

const sharedLeadingLines = (a: ReadonlyArray<string>, b: ReadonlyArray<string>): number => {
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) {
    head++;
  }
  return head;
};

const writtenFile = (path: string, content: string): FileChange => {
  const lines = signed("+", linesOf(content));
  const kept = within(lines, changeLimit);
  return new FileChange({
    path,
    hunks: [new ChangeHunk({ oldStart: 0, newStart: 1, lines: kept.lines })],
    added: lines.length,
    removed: 0,
    cut: kept.cut,
    everyOccurrence: false,
  });
};

const editedFile = (
  path: string,
  oldText: string,
  newText: string,
  everyOccurrence: boolean,
): FileChange => {
  const oldLines = linesOf(oldText);
  const newLines = linesOf(newText);
  const head = sharedLeadingLines(oldLines, newLines);
  const tail = sharedLeadingLines(
    oldLines.slice(head).toReversed(),
    newLines.slice(head).toReversed(),
  );
  const oldMiddle = oldLines.slice(head, oldLines.length - tail);
  const newMiddle = newLines.slice(head, newLines.length - tail);
  const middle = lineDiff(oldMiddle, newMiddle);
  const whole = [
    ...signed(" ", oldLines.slice(0, head)),
    ...middle,
    ...signed(" ", oldLines.slice(oldLines.length - tail)),
  ];
  const counts = { added: countOf(middle, "+"), removed: countOf(middle, "-") };
  const fits = within(whole, changeLimit);
  if (!fits.cut) {
    return new FileChange({
      path,
      hunks: [new ChangeHunk({ oldStart: null, newStart: null, lines: fits.lines })],
      ...counts,
      cut: false,
      everyOccurrence,
    });
  }
  const oldSide = within(signed("-", oldMiddle), editSideLimit);
  const newSide = within(signed("+", newMiddle), editSideLimit);
  const runs = oldSide.cut
    ? [oldSide.lines, newSide.lines]
    : [[...oldSide.lines, ...newSide.lines]];
  return new FileChange({
    path,
    hunks: runs.map((lines) => new ChangeHunk({ oldStart: null, newStart: null, lines })),
    ...counts,
    cut: newSide.cut || tail > 0,
    everyOccurrence,
  });
};

const decodeWrite = Schema.decodeUnknownOption(
  Schema.Struct({ file_path: Schema.String, content: Schema.String }),
);

const decodeEdit = Schema.decodeUnknownOption(
  Schema.Struct({
    file_path: Schema.String,
    old_string: Schema.String,
    new_string: Schema.String,
    replace_all: Schema.optionalKey(Schema.Boolean),
  }),
);

/**
 * The change the tool call Claude Code asks about will make to a file, from its input, cut
 * short when long: a file write's content, or an edit's change, made at every place its old
 * text stands when it replaces all of them. Null for any other tool and an input of another
 * shape. The user sees it before they allow the call, and no file is read before then, so an
 * edit's place in its file is not known and its lines carry no numbers: its old text's lines
 * are removed and its new text's added, with the lines both share kept, the removed before the
 * added where they meet. A change too long to hold whole drops the lines it keeps and shows its
 * removed lines, then its added ones, each side cut to half the limit, with how many lines the
 * whole change adds and removes.
 */
export const fileChangeOf = (tool: string, input: unknown): FileChange | null => {
  switch (tool) {
    case "Write":
      return Option.match(decodeWrite(input), {
        onNone: () => null,
        onSome: (write) => writtenFile(write.file_path, write.content),
      });
    case "Edit":
      return Option.match(decodeEdit(input), {
        onNone: () => null,
        onSome: (edit) =>
          edit.old_string === ""
            ? writtenFile(edit.file_path, edit.new_string)
            : editedFile(
                edit.file_path,
                edit.old_string,
                edit.new_string,
                edit.replace_all === true,
              ),
      });
    default:
      return null;
  }
};
