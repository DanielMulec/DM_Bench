import { Option, Schema } from "effect";

/**
 * The most of a detail a permission holds, in UTF-16 code units: a notebook cell or a command
 * can be long, and the request travels to every Client and is saved in the Session Record.
 */
export const detailLimit = 10_000;

const cutMark = "\n…";

const endsInFirstHalfOfTwoUnitCharacter = /[\uD800-\uDBFF]$/;

/**
 * The text cut to `limit` code units, the mark that it was cut among them, never between the
 * two halves of a character that takes two code units.
 */
export const cutText = (text: string, limit: number, mark: string): string => {
  if (text.length <= limit) {
    return text;
  }
  const kept = text.slice(0, Math.max(0, limit - mark.length));
  return `${endsInFirstHalfOfTwoUnitCharacter.test(kept) ? kept.slice(0, -1) : kept}${mark}`;
};

const decodeNotebookEdit = Schema.decodeUnknownOption(
  Schema.Struct({
    new_source: Schema.String,
    edit_mode: Schema.optionalKey(Schema.Literals(["replace", "insert", "delete"])),
  }),
);

const decodeBash = Schema.decodeUnknownOption(Schema.Struct({ command: Schema.String }));

const uncappedDetail = (tool: string, input: unknown): string | null => {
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
 * another shape, and nothing to show; a file write or edit shows its change to the file
 * instead (`fileChangeOf`). The user sees it before they allow the call.
 */
export const permissionDetailOf = (tool: string, input: unknown): string | null => {
  const detail = uncappedDetail(tool, input);
  return detail === null || detail === "" ? null : cutText(detail, detailLimit, cutMark);
};
