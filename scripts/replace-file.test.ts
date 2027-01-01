import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { replaceFile, temporaryBeside } from "./replace-file.ts";

let folder = "";
let file = "";

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "dm-bench-replace-file-test-"));
  file = join(folder, "file.ts");
});

afterEach(() => {
  rmSync(folder, { recursive: true, force: true });
});

describe("a file replaced in one step", () => {
  it("is its owner's alone where it is new", () => {
    replaceFile(file, "new", "writer");

    expect(readFileSync(file, "utf8")).toBe("new");
    expect(statSync(file).mode % 0o1000).toBe(0o600);
    expect(readdirSync(folder)).toEqual(["file.ts"]);
  });

  it("stays as it is where a link stands at the temporary name, as do the link and its target", () => {
    const theirs = join(folder, "theirs.ts");
    const temporary = temporaryBeside(file, "writer");
    writeFileSync(file, "old");
    writeFileSync(theirs, "theirs");
    symlinkSync(theirs, temporary);

    expect(() => replaceFile(file, "new", "writer")).toThrow(/EEXIST/u);

    expect(readFileSync(theirs, "utf8")).toBe("theirs");
    expect(readFileSync(file, "utf8")).toBe("old");
    expect(lstatSync(temporary).isSymbolicLink()).toBe(true);
  });

  it("leaves no temporary file where it cannot be put in place", () => {
    mkdirSync(file);

    expect(() => replaceFile(file, "new", "writer")).toThrow(/EISDIR/u);

    expect(readdirSync(folder)).toEqual(["file.ts"]);
  });
});
