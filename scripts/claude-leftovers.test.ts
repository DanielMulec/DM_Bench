import { harnessFilesIn, harnessFilesNow } from "@dm-bench/host-program/test-modules";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

let root = "";
let state = "";

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "dm-bench-leftovers-test-")));
  state = join(root, "state.json");
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

// oxlint-disable-next-line dm-bench/no-harness-name -- the name of the script under test
const script = join(import.meta.dirname, "claude-leftovers.ts");

const leftovers = (...args: ReadonlyArray<string>) => {
  const run = spawnSync(process.execPath, [script, ...args], {
    encoding: "utf8",
    env: { ...process.env, ...harnessFilesIn(join(root, "harness-files")) },
    timeout: 30_000,
  });
  return { status: run.status, output: run.stdout, errors: run.stderr };
};

const conversationsOf = (folder: string) =>
  join(root, "harness-files", "projects", folder.replaceAll(/[^a-zA-Z0-9]/gu, "-"));

const converse = (folder: string) => {
  const conversations = conversationsOf(folder);
  const file = join(conversations, `${randomUUID()}.jsonl`);
  mkdirSync(conversations, { recursive: true });
  writeFileSync(file, `${JSON.stringify({ cwd: folder })}\n`);
  return { conversations, file };
};

describe("what a run left in the Harness's own folders", { timeout: 60_000 }, () => {
  it("tells what a run added, and removes only what its working folder named", () => {
    const before = leftovers("before", state);
    const untouched = leftovers("after", state, "--fail-on-new");
    const { conversations: own, file } = converse(join(root, "work"));
    const { conversations: others } = converse(join(root, "elsewhere"));
    const unknown = join(root, "harness-files", "plans", "unknown.md");
    mkdirSync(join(unknown, ".."));
    writeFileSync(unknown, "");

    const after = leftovers("after", state);
    const failing = leftovers("after", state, "--fail-on-new");
    const ownThere = leftovers("after", state, "--folder", join(root, "work"), "--fail-on-new");
    const removed = leftovers("remove", state, "--folder", join(root, "work"));
    const ownLeft = leftovers("after", state, "--folder", join(root, "work"), "--fail-on-new");

    expect(before).toEqual({ status: 0, output: "", errors: "" });
    expect(untouched).toEqual({ status: 0, output: "", errors: "" });
    expect(after.output.split("\n").toSorted()).toEqual(
      ["", `new: ${own}`, `new: ${others}`, `new: ${unknown}`].toSorted(),
    );
    expect([after.status, failing.status]).toEqual([0, 1]);
    expect(ownThere).toEqual({
      status: 1,
      output: `not attributed: ${unknown}\nnew: ${file}\nnew: ${own}\n`,
      errors: "",
    });
    expect(removed).toEqual({
      status: 0,
      output: `removed: ${file}\nremoved: ${own}\nnot attributed: ${unknown}\n`,
      errors: "",
    });
    expect(ownLeft).toEqual({ status: 0, output: `not attributed: ${unknown}\n`, errors: "" });
    expect([own, others, unknown].map((path) => existsSync(path))).toEqual([false, true, true]);
  });

  it.each([[[]], [["--folder", ""]], [["--folder", "/"]], [["--folder", "work"]]])(
    "removes nothing with %j in place of a working folder",
    (args) => {
      leftovers("before", state);
      const { file: added } = converse(join(root, "work"));

      const { errors, status } = leftovers("remove", state, ...args);

      expect(errors).toMatch(/--folder <working folder>|The working folder is/u);
      expect(status).toBe(2);
      expect(existsSync(added)).toBe(true);
    },
  );

  it("keeps the state it took, and says when there is none", () => {
    writeFileSync(state, "{}");

    const again = leftovers("before", state);
    const missing = leftovers("after", join(root, "missing.json"));
    const unknown = leftovers("sweep", state);

    expect([again.status, missing.status, unknown.status]).toEqual([2, 2, 2]);
    expect(readFileSync(state, "utf8")).toBe("{}");
  });

  it("is given no folder of the user's while the tests run", () => {
    expect(Object.keys(harnessFilesNow()).filter((path) => !path.startsWith(tmpdir()))).toEqual([]);
  });
});
