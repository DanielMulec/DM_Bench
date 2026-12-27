/**
 * The detail of a permission Claude Code asks for: what the tool call will do in full, read
 * from the input of its ask, for the user to see before they allow it. A file write or edit
 * shows its change to the file instead (`file-change.ts`).
 */
import { Option, Schema } from "effect";

/**
 * The most of a detail a permission holds, in UTF-16 code units: a notebook cell or a command
 * can be long, and the request travels to every Client and is saved in the Session Record.
 */
export const detailLimit = 10_000;

// Where a detail that was cut ends, on a line of its own.
const cutMark = "\n…";

// A text that ends in the first half of a character that takes two code units.
const firstHalfAtEnd = /[\uD800-\uDBFF]$/;

/**
 * The text cut to `limit` code units, the mark that it was cut among them, never between the
 * two halves of a character that takes two code units.
 */
export const cutText = (text: string, limit: number, mark: string): string => {
  if (text.length <= limit) {
    return text;
  }
  const kept = text.slice(0, Math.max(0, limit - mark.length));
  return `${firstHalfAtEnd.test(kept) ? kept.slice(0, -1) : kept}${mark}`;
};

const decodeNotebookEdit = Schema.decodeUnknownOption(
  Schema.Struct({
    new_source: Schema.String,
    edit_mode: Schema.optionalKey(Schema.Literals(["replace", "insert", "delete"])),
  }),
);

const decodeBash = Schema.decodeUnknownOption(Schema.Struct({ command: Schema.String }));

// The detail before it is capped, of the tools whose input says what the call will do.
const fullDetail = (tool: string, input: unknown): string | null => {
  switch (tool) {
    case "NotebookEdit":
      return Option.match(decodeNotebookEdit(input), {
        onNone: () => null,
        onSome: (edit) => (edit.edit_mode === "delete" ? null : edit.new_source),
      });
    case "Bash":
      return Option.match(decodeBash(input), {
        onNone: () => null,
        onSome: ({ command }) => command,
      });
    default:
      return null;
  }
};

/**
 * What the tool call Claude Code asks about will do, from its input, cut short when long: a
 * notebook edit's new cell source, or a command in full. Null for any other tool, an input of
 * another shape, and nothing to show.
 */
export const permissionDetailOf = (tool: string, input: unknown): string | null => {
  const detail = fullDetail(tool, input);
  return detail === null || detail === "" ? null : cutText(detail, detailLimit, cutMark);
};
