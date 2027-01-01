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

export const temporaryBeside = (path: string, writer: string): string =>
  join(dirname(path), `.${basename(path)}.${writer}`);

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
