import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { labelOf, putCopy } from "../test-support/app-copies.ts";
import { cleanUpAtStart, swapAtQuit } from "./quit-swap.ts";

describe("the swap at quit", () => {
  let root = "";
  let app = "";
  let hidden = "";
  let ready = "";
  let executable = "";

  const entries = () => readdirSync(hidden).toSorted();
  const unchanged = () => {
    expect(labelOf(app)).toBe("old");
    expect(
      existsSync(hidden) ? entries().filter((name) => name.startsWith("replaced-")) : [],
    ).toEqual([]);
  };
  const quit = (
    given: { packaged?: boolean; afterFailure?: boolean; rename?: typeof renameSync } = {},
  ) =>
    swapAtQuit({
      packaged: given.packaged ?? true,
      afterFailure: given.afterFailure ?? false,
      executable,
      ...(given.rename === undefined ? null : { rename: given.rename }),
    });

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "dm-bench-quit-swap-"));
    app = join(root, "DM Bench.app");
    hidden = join(root, ".dm-bench");
    ready = join(hidden, "ready");
    executable = join(app, "Contents/MacOS/DM Bench");
    putCopy(app, "old");
    putCopy(ready, "new");
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("moves its own app into the hidden folder and the new copy into its place", () => {
    const line = quit();

    expect(labelOf(app)).toBe("new");
    const [replaced, ...others] = entries();
    expect(others).toEqual([]);
    expect(replaced).toMatch(/^replaced-/u);
    expect(labelOf(join(hidden, replaced ?? ""))).toBe("old");
    expect(line).toBe(
      `swapped in the new copy from ${ready} as ${app}; the old copy waits in ${join(hidden, replaced ?? "")} for the next start.`,
    );
    expect(entries().filter((name) => name.endsWith(".app"))).toEqual([]);
  });

  it("undoes the first rename when the second fails", () => {
    const line = quit({
      rename: (from, to) => {
        if (from === ready) {
          throw new Error("EXDEV: the second rename failed");
        }
        renameSync(from, to);
      },
    });

    expect(labelOf(app)).toBe("old");
    expect(labelOf(ready)).toBe("new");
    expect(entries()).toEqual(["ready"]);
    expect(line).toBe(
      `the new copy in ${ready} was not swapped in: the old copy was moved back into its place: ` +
        `${ready} could not be moved into place: EXDEV: the second rename failed.`,
    );
  });

  it("names where the old copy is when the undo fails too", () => {
    const line = quit({
      rename: (from, to) => {
        if (from !== app) {
          throw new Error("EIO");
        }
        renameSync(from, to);
      },
    });

    expect(existsSync(app)).toBe(false);
    const [replaced] = entries().filter((name) => name.startsWith("replaced-"));
    expect(labelOf(join(hidden, replaced ?? ""))).toBe("old");
    expect(line).toBe(
      `the new copy in ${ready} was not swapped in: no copy is at ${app}, and the old copy is kept ` +
        `at ${join(hidden, replaced ?? "")}: ${ready} could not be moved into place: EIO; moving ` +
        "the old copy back failed: EIO.",
    );
  });

  it("leaves both as they were when its own app cannot be moved aside", () => {
    const line = quit({
      rename: () => {
        throw new Error("EACCES: permission denied");
      },
    });

    expect(labelOf(app)).toBe("old");
    expect(entries()).toEqual(["ready"]);
    expect(line).toBe(
      `the new copy in ${ready} was not swapped in: the old copy stays as it was: ${app} could ` +
        "not be moved aside: EACCES: permission denied.",
    );
  });

  describe("does nothing", () => {
    it("for a Shell that is not packaged", () => {
      expect(quit({ packaged: false })).toBeUndefined();
      unchanged();
    });

    it("after a failed start, and says so", () => {
      expect(quit({ afterFailure: true })).toBe(
        `a new copy waits in ${ready}, and a quit after a failure swaps nothing.`,
      );
      unchanged();
      expect(labelOf(ready)).toBe("new");
    });

    it("without a complete new copy", () => {
      rmSync(ready, { recursive: true });
      expect(quit()).toBeUndefined();
      unchanged();
    });

    it("with an unfinished copy and a complete one not yet named to wait", () => {
      renameSync(ready, join(hidden, "new.unfinished-a"));
      putCopy(join(hidden, "new-b"), "new");
      expect(quit()).toBeUndefined();
      unchanged();
      expect(entries()).toEqual(["new-b", "new.unfinished-a"]);
    });

    for (const [what, make] of [
      [
        "a link",
        () => {
          putCopy(join(root, "elsewhere"), "elsewhere");
          symlinkSync(join(root, "elsewhere"), ready);
        },
      ],
      ["an empty folder", () => mkdirSync(ready)],
      ["another app", () => putCopy(ready, "other", "com.example.other")],
      [
        "a copy without its executable",
        () => {
          putCopy(ready, "new");
          rmSync(join(ready, "Contents/MacOS/DM Bench"));
        },
      ],
      [
        "a copy whose executable is a folder",
        () => {
          putCopy(ready, "new");
          rmSync(join(ready, "Contents/MacOS/DM Bench"));
          mkdirSync(join(ready, "Contents/MacOS/DM Bench"));
        },
      ],
      [
        "a copy without its Info.plist",
        () => {
          putCopy(ready, "new");
          rmSync(join(ready, "Contents/Info.plist"));
        },
      ],
    ] as const) {
      it(`when what waits is ${what}, and says so`, () => {
        rmSync(ready, { recursive: true });
        make();
        expect(quit()).toBe(`${ready} is no complete Installed Copy, and this quit swaps nothing.`);
        unchanged();
      });
    }

    it("when the hidden folder is a link to another folder, and says so", () => {
      const elsewhere = join(root, "elsewhere");
      renameSync(hidden, elsewhere);
      symlinkSync(elsewhere, hidden);

      expect(quit()).toBe(`${hidden} is no folder of DM Bench's own, and this quit swaps nothing.`);
      expect(labelOf(app)).toBe("old");
      expect(readdirSync(elsewhere)).toEqual(["ready"]);
    });

    it("and throws nothing when the hidden folder cannot be read", () => {
      chmodSync(hidden, 0o000);
      try {
        expect(quit()).toMatch(
          /^the swap at quit stopped before it moved anything: EACCES: permission denied, lstat /u,
        );
      } finally {
        chmodSync(hidden, 0o700);
      }
      unchanged();
    });

    it("without a hidden folder", () => {
      rmSync(hidden, { recursive: true });
      expect(quit()).toBeUndefined();
      unchanged();
    });

    it("for an executable that lies in no app", () => {
      executable = join(root, "bin/DM Bench");
      expect(quit()).toBeUndefined();
      unchanged();
    });
  });

  describe("at the next start", () => {
    it("removes each replaced copy, after macOS forgot it, and nothing else", async () => {
      quit();
      putCopy(join(hidden, "replaced-earlier"), "earlier");
      mkdirSync(join(hidden, "new.unfinished-a"));
      const forgotten: Array<string> = [];

      const lines = await cleanUpAtStart({
        packaged: true,
        executable,
        forget: async (copy) => {
          forgotten.push(copy);
          expect(existsSync(copy)).toBe(true);
          return undefined;
        },
      });

      expect(entries()).toEqual(["new.unfinished-a"]);
      expect(forgotten).toHaveLength(2);
      expect(lines).toEqual(forgotten.map((copy) => `Removed the replaced copy ${copy}.`));
      expect(labelOf(app)).toBe("new");
    });

    it("says what macOS could not forget, and removes the copy all the same", async () => {
      putCopy(join(hidden, "replaced-a"), "a");

      const lines = await cleanUpAtStart({
        packaged: true,
        executable,
        forget: async (copy) => `Launch Services could not forget ${copy}: -10814`,
      });

      expect(lines).toEqual([
        `Launch Services could not forget ${join(hidden, "replaced-a")}: -10814`,
        `Removed the replaced copy ${join(hidden, "replaced-a")}.`,
      ]);
      expect(entries()).toEqual(["ready"]);
    });

    it("keeps the replaced copies while no Installed Copy is in its own app's place", async () => {
      putCopy(join(hidden, "replaced-a"), "a");
      rmSync(app, { recursive: true });

      expect(
        await cleanUpAtStart({ packaged: true, executable, forget: async () => undefined }),
      ).toEqual([`Kept the replaced copies in ${hidden}: no Installed Copy is at ${app}.`]);
      expect(entries()).toEqual(["ready", "replaced-a"]);
    });

    it("removes nothing for a Shell that is not packaged", async () => {
      putCopy(join(hidden, "replaced-a"), "a");

      expect(await cleanUpAtStart({ packaged: false, executable })).toEqual([]);
      expect(entries()).toEqual(["ready", "replaced-a"]);
    });
  });
});
