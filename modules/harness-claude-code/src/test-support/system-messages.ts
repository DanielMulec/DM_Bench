import type { Played } from "../replay/recorded.ts";

/** Whether the recording's line is a system message of Claude Code's of that `subtype`. */
export const isOut = (line: Played, subtype: string) =>
  "out" in line &&
  line.out.type === "system" &&
  "subtype" in line.out &&
  line.out.subtype === subtype;
