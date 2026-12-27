/**
 * The detail of a permission Claude Code asks for: what the tool call will do in full, read
 * from the input of its ask, for the user to see before they allow it.
 */
import { Option, Schema } from "effect";

/**
 * The most of a detail a permission holds, in UTF-16 code units: a file write's content can
 * be megabytes, and the request travels to every Client and is saved in the Session Record.
 */
export const detailLimit = 10_000;

// Where a detail that was cut ends, on a line of its own.
const cutMark = "\n…";

// A text that ends in the first half of a character that takes two code units.
const firstHalfAtEnd = /[\uD800-\uDBFF]$/;

const decodeWrite = Schema.decodeUnknownOption(Schema.Struct({ content: Schema.String }));

const decodeEdit = Schema.decodeUnknownOption(
  Schema.Struct({ old_string: Schema.String, new_string: Schema.String }),
);

const decodeNotebookEdit = Schema.decodeUnknownOption(
  Schema.Struct({
    new_source: Schema.String,
    edit_mode: Schema.optionalKey(Schema.Literals(["replace", "insert", "delete"])),
  }),
);

const decodeBash = Schema.decodeUnknownOption(Schema.Struct({ command: Schema.String }));

// The lines of a text, each after the prefix; an empty text has none.
const prefixedLines = (prefix: string, text: string): ReadonlyArray<string> =>
  text === "" ? [] : text.split("\n").map((line) => `${prefix}${line}`);

/**
 * The detail cut to `detailLimit` with the mark that it was cut, never between the two halves
 * of a character that takes two code units.
 */
const capped = (detail: string): string => {
  if (detail.length <= detailLimit) {
    return detail;
  }
  const kept = detail.slice(0, detailLimit - cutMark.length);
  return `${firstHalfAtEnd.test(kept) ? kept.slice(0, -1) : kept}${cutMark}`;
};

// The detail before it is capped, of the tools whose input says more than `asked`.
const fullDetail = (tool: string, input: unknown, asked: string): string | null => {
  switch (tool) {
    case "Write":
      return Option.match(decodeWrite(input), {
        onNone: () => null,
        onSome: ({ content }) => content,
      });
    case "Edit":
      return Option.match(decodeEdit(input), {
        onNone: () => null,
        onSome: (edit) =>
          [...prefixedLines("- ", edit.old_string), ...prefixedLines("+ ", edit.new_string)].join(
            "\n",
          ),
      });
    case "NotebookEdit":
      return Option.match(decodeNotebookEdit(input), {
        onNone: () => null,
        onSome: (edit) => (edit.edit_mode === "delete" ? null : edit.new_source),
      });
    case "Bash":
      return Option.match(decodeBash(input), {
        onNone: () => null,
        onSome: ({ command }) => (command === asked ? null : command),
      });
    default:
      return null;
  }
};

/**
 * What the tool call Claude Code asks about will do in full, from its input: a file write's
 * content, an edit's change as the old text's lines after "- " and the new text's after
 * "+ ", a notebook edit's new cell source, or a command that `asked` does not hold whole.
 * Null for any other tool, an input of another shape, and nothing to show.
 */
export const permissionDetailOf = (tool: string, input: unknown, asked: string): string | null => {
  const detail = fullDetail(tool, input, asked);
  return detail === null || detail === "" ? null : capped(detail);
};
