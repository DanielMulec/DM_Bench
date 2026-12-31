import type { Played } from "../replay/recorded.ts";

export const isSystemMessageOfSubtype = (line: Played, subtype: string) =>
  "out" in line &&
  line.out.type === "system" &&
  "subtype" in line.out &&
  line.out.subtype === subtype;
