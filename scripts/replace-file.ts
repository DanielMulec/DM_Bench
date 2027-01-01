import {
  chmodSync,
  closeSync,
  openSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";

/**
 * Makes a file of its owner's alone where nothing stands yet, not even a link; throws where something
 * does, and leaves nothing of its own where the writing fails.
 */
export const writeNewFile = (path: string, content: string | Buffer): void => {
  const file = openSync(path, "wx", 0o600);
  try {
    writeFileSync(file, content);
  } catch (error) {
    rmSync(path, { force: true });
    throw error;
  } finally {
    closeSync(file);
  }
};

/** Where `replaceFile` writes first; a writer that was killed can leave a file there. */
export const temporaryBeside = (path: string, writer: string): string =>
  join(dirname(path), `.${basename(path)}.${writer}`);

/**
 * Puts `content` at `path` in one step, so that a writer killed meanwhile leaves the old file whole.
 * The file keeps its mode, and a new one is its owner's alone. `writer` is a name no other writer has,
 * so a random one.
 */
export const replaceFile = (path: string, content: string | Buffer, writer: string): void => {
  const temporary = temporaryBeside(path, writer);
  writeNewFile(temporary, content);
  try {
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
