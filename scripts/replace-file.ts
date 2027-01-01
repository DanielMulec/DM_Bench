import { chmodSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

/** Where `replaceFile` writes first; a writer that was killed can leave a file there. */
export const temporaryBeside = (path: string, writer: string): string =>
  join(dirname(path), `.${basename(path)}.${writer}`);

/**
 * Puts `content` at `path` in one step, so that a writer killed meanwhile leaves the old file whole.
 * The file keeps its mode, and a new one is its owner's alone. `writer` tells two at once apart.
 */
export const replaceFile = (path: string, content: string | Buffer, writer: string): void => {
  const temporary = temporaryBeside(path, writer);
  try {
    writeFileSync(temporary, content, { mode: 0o600 });
    const mode = statSync(path, { throwIfNoEntry: false })?.mode;
    if (mode !== undefined) {
      chmodSync(temporary, mode);
    }
    renameSync(temporary, path);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
};
