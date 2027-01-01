import { Option, Schema } from "effect";

export const detailLimit = 10_000;

const cutMark = "\n…";

const endsInFirstHalfOfTwoUnitCharacter = /[\uD800-\uDBFF]$/;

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

export const permissionDetailOf = (tool: string, input: unknown): string | null => {
  const detail = uncappedDetail(tool, input);
  return detail === null || detail === "" ? null : cutText(detail, detailLimit, cutMark);
};
