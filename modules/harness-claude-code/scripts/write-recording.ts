import { Console, Effect } from "effect";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { recordingsFolder } from "../src/recordings.ts";
import type { Entry } from "../src/recordings.ts";
import { replacements, tidied } from "../src/scrubbing.ts";

interface RecordingMade {
  readonly name: string;
  /** Its first line, beside the Model and Claude Code's version, which its entries tell. */
  readonly about: object;
  readonly entries: ReadonlyArray<Entry>;
  readonly workingFolder: ReadonlyArray<string>;
  readonly foldersOwnCommands?: ReadonlyArray<string>;
}

/** Writes what a run recorded into the recordings' folder, tidied and without this Mac's paths. */
export const writeRecording = ({
  about,
  entries,
  foldersOwnCommands = [],
  name,
  workingFolder,
}: RecordingMade) => {
  const init = entries.flatMap((entry) =>
    "out" in entry && entry.out.type === "system" && entry.out.subtype === "init"
      ? [entry.out]
      : [],
  )[0];
  const whole = {
    ...about,
    model: init?.model ?? null,
    claudeCode: init?.claude_code_version ?? null,
  };
  const ownCommands = new Set(foldersOwnCommands);
  const lines = [{ about: whole }, ...entries.flatMap((entry) => tidied(entry, ownCommands))].map(
    (line) =>
      replacements(workingFolder).reduce(
        (text, [path, replacement]) => text.replaceAll(path, replacement),
        JSON.stringify(line),
      ),
  );
  const file = join(recordingsFolder, `${name}.jsonl`);
  return Effect.andThen(
    Effect.sync(() => writeFileSync(file, `${lines.join("\n")}\n`)),
    Console.log(`Wrote ${lines.length} lines to ${file}.`),
  );
};
