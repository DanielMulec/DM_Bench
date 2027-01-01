import { Data, Effect } from "effect";
import { constants } from "node:fs";
import { access, realpath, stat } from "node:fs/promises";
import { delimiter, join } from "node:path";

export class ClaudeMissing extends Data.TaggedError("ClaudeMissing") {}

export const noClaude = "No `claude` is on the PATH.";

const isExecutable = (file: string) =>
  access(file, constants.X_OK).then(
    () => true,
    () => false,
  );

const claudeOn = (searchPath: string) =>
  Effect.promise(async () => {
    for (const folder of searchPath.split(delimiter)) {
      const file = join(folder, "claude");
      if (folder.length > 0 && (await isExecutable(file))) {
        return file;
      }
    }
    return undefined;
  });

export const installedClaude = (searchPath: string): Effect.Effect<string, ClaudeMissing> =>
  claudeOn(searchPath).pipe(
    Effect.filterOrFail(
      (found) => found !== undefined,
      () => new ClaudeMissing(),
    ),
  );

interface InstalledProgram {
  readonly file: string;
  readonly inode: number;
  readonly bytes: number;
  readonly writtenAt: number;
}

// An update of Claude Code points the installed link to a new file, or writes a new program under
// the old file's name (#90).
export const programAt = (executable: string): Effect.Effect<InstalledProgram | undefined> =>
  Effect.gen(function* () {
    const file = yield* Effect.tryPromise(() => realpath(executable));
    const stats = yield* Effect.tryPromise(() => stat(file));
    return { file, inode: stats.ino, bytes: stats.size, writtenAt: stats.mtimeMs };
  }).pipe(Effect.orElseSucceed(() => undefined));

export const programOn = (searchPath: string): Effect.Effect<InstalledProgram | undefined> =>
  Effect.flatMap(claudeOn(searchPath), (found) =>
    found === undefined ? Effect.undefined : programAt(found),
  );
