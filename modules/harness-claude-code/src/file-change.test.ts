/**
 * The change a permission's file write or edit shows, line by line, from the input of the ask
 * alone: the lines an edit leaves as they were kept, and a long change cut short so that the
 * new text still shows, with the counts of the whole change.
 */
import { ChangedLine, ChangeHunk } from "@dm-bench/core/shapes";
import { assert, describe, it } from "@effect/vitest";

import { changeLimit, fileChangeOf } from "./file-change.ts";

const line = (sign: ChangedLine["sign"], text: string) => new ChangedLine({ sign, text });

const textLength = (hunks: ReadonlyArray<ChangeHunk>): number =>
  hunks.flatMap((hunk) => hunk.lines).reduce((sum, { text }) => sum + text.length + 1, 0);

const edit = (oldString: string, newString: string, replaceAll?: boolean) =>
  fileChangeOf("Edit", {
    file_path: "/a.py",
    old_string: oldString,
    new_string: newString,
    ...(replaceAll === undefined ? null : { replace_all: replaceAll }),
  });

describe("the change of a permission's file write or edit", () => {
  it("shows an edit's lines at no known place, with the lines both sides share kept", () => {
    const change = edit("a = 1\nb = 2\nc = 3", "a = 9\nb = 2\nc = 8\nd = 4");

    assert.deepStrictEqual(change?.hunks, [
      new ChangeHunk({
        oldStart: null,
        newStart: null,
        lines: [
          line("-", "a = 1"),
          line("+", "a = 9"),
          line(" ", "b = 2"),
          line("-", "c = 3"),
          line("+", "c = 8"),
          line("+", "d = 4"),
        ],
      }),
    ]);
    assert.deepInclude(change, { added: 3, removed: 2, cut: false, everyOccurrence: false });
  });

  it("shows an edit that takes a line out with nothing in its place as the line removed alone", () => {
    assert.deepStrictEqual(edit("b\n", "")?.hunks[0]?.lines, [line("-", "b")]);
  });

  it("says when an edit is made at every place its old text stands", () => {
    assert.isTrue(edit("x", "y", true)?.everyOccurrence);
    assert.isFalse(edit("x", "y", false)?.everyOccurrence);
  });

  it("shows a file write, and an edit of no old text, as a new file from its first line", () => {
    const written = fileChangeOf("Write", { file_path: "/a", content: "x\ny\n" });

    assert.deepStrictEqual(written?.hunks, [
      new ChangeHunk({ oldStart: 0, newStart: 1, lines: [line("+", "x"), line("+", "y")] }),
    ]);
    assert.deepStrictEqual(edit("", "y\n")?.hunks, [
      new ChangeHunk({ oldStart: 0, newStart: 1, lines: [line("+", "y")] }),
    ]);
    assert.deepStrictEqual(fileChangeOf("Write", { file_path: "/a", content: "" })?.hunks, [
      new ChangeHunk({ oldStart: 0, newStart: 1, lines: [] }),
    ]);
  });

  it("cuts each side of a long edit at half the limit, so that the new text always shows, and counts the whole", () => {
    const oldText = Array.from({ length: 2000 }, (_, at) => `old line ${at}`).join("\n");

    const change = edit(oldText, "the new text");

    const [removed, added] = change?.hunks ?? [];
    assert.isAtMost(textLength(change?.hunks ?? []), changeLimit);
    assert.strictEqual(removed?.lines[0]?.text, "old line 0");
    assert.deepStrictEqual(added?.lines, [line("+", "the new text")]);
    assert.deepInclude(change, { added: 1, removed: 2000, cut: false });
  });

  it("cuts a huge file write at its limit, and a single huge line inside a character", () => {
    const many = fileChangeOf("Write", { file_path: "/a", content: "line\n".repeat(5000) });
    const one = fileChangeOf("Write", { file_path: "/a", content: `a${"😀".repeat(changeLimit)}` });

    assert.isTrue(many?.cut);
    assert.strictEqual(many?.added, 5000);
    assert.isAtMost(textLength(many?.hunks ?? []), changeLimit);
    const text = one?.hunks[0]?.lines[0]?.text ?? "";
    assert.isTrue(one?.cut);
    assert.isAtMost(text.length + 1, changeLimit);
    assert.isTrue(text.endsWith("…"));
    assert.isTrue(text.isWellFormed());
  });

  it("is none for another tool and an input of another shape", () => {
    assert.isNull(fileChangeOf("Bash", { command: "ls" }));
    assert.isNull(fileChangeOf("Edit", { file_path: "/a", old_string: "x" }));
  });
});
