import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import {
  childTimeoutMillis,
  plant,
  repo,
  repositoryForTests,
  unusedCheck,
  unusedFile,
  withLine,
} from "./test-support/working-tree-copies.ts";

// knip never reports an export whose comment carries one of these tags, whatever its
// configuration says; an exception belongs in the configuration, with its reason. Git's
// extended patterns have no word boundary on every platform, so the end is spelled out.
const taggedExports = (folder: string) =>
  spawnSync(
    "git",
    [
      "grep",
      "--untracked",
      "--line-number",
      "--extended-regexp",
      "@(public|beta|alias)([^[:alnum:]_-]|$)",
      "--",
      "*.ts",
      "*.tsx",
      "*.js",
      "*.mjs",
      "*.cjs",
      ":!scripts/checks-unused.test.ts",
    ],
    { cwd: folder, encoding: "utf8", timeout: childTimeoutMillis },
  );

describe("the check for unused code", { timeout: 120_000 }, () => {
  // A copy with packages of its own: in a copy that links this working tree's packages, a
  // package's name leads to this working tree's files.
  const repository = repositoryForTests();

  it("is part of pnpm check and not of the static checks the pre-commit hook runs", () => {
    const manifest: unknown = JSON.parse(readFileSync(join(repo, "package.json"), "utf8"));

    expect(manifest).toMatchObject({
      scripts: {
        "check:unused": "knip",
        check: expect.stringContaining("pnpm run check:unused"),
        "check:static": expect.not.stringMatching(/knip|check:unused/),
      },
    });
  });

  it("finds no tag in this working tree that hides an export from knip, and finds a planted one", () => {
    plant(repository.folder, {
      "packages/core/src/tagged.ts": "/** @public */\nexport const tagged = 1;\n",
    });

    const inWorkingTree = taggedExports(repo);
    const planted = taggedExports(repository.folder);

    expect(inWorkingTree.stdout).toBe("");
    expect(inWorkingTree.status, inWorkingTree.stderr).toBe(1);
    expect(planted.stdout).toContain("packages/core/src/tagged.ts");
  });

  it("passes this working tree, with the entry points started by hand", () => {
    const { output, status } = unusedCheck(repository.folder);

    expect(output).not.toContain("live-check.ts");
    expect(output).not.toContain("record.ts");
    expect(status, output).toBe(0);
  });

  it("fails a file that nothing imports", () => {
    plant(repository.folder, unusedFile);

    const { output, status } = unusedCheck(repository.folder);

    expect(output).toContain("Unused files");
    expect(output).toContain("packages/core/src/unused.ts");
    expect(status).not.toBe(0);
  });

  it("fails an export that nothing uses, inside a package and in its listed entry point", () => {
    const inside = "packages/core/src/turns.ts";
    const entryPoint = "packages/ui/src/class-names.ts";
    plant(repository.folder, {
      ...withLine(repository.folder, inside, "export const unusedInside = 1;"),
      ...withLine(repository.folder, entryPoint, "export const unusedInEntryPoint = 1;"),
    });

    const { output, status } = unusedCheck(repository.folder);

    expect(output).toContain("Unused exports");
    expect(output).toMatch(new RegExp(`unusedInside\\s+${inside}`));
    expect(output).toMatch(new RegExp(`unusedInEntryPoint\\s+${entryPoint}`));
    expect(status).not.toBe(0);
  });

  it("fails a dependency that nothing uses", () => {
    const manifestFile = "packages/ui/package.json";
    const manifest = readFileSync(join(repository.folder, manifestFile), "utf8");
    plant(repository.folder, {
      [manifestFile]: manifest.replace(
        '"dependencies": {',
        '"dependencies": {\n    "zod": "4.6.7",',
      ),
    });

    const { output, status } = unusedCheck(repository.folder);

    expect(output).toContain("Unused dependencies");
    expect(output).toMatch(new RegExp(`zod\\s+${manifestFile}`));
    expect(status).not.toBe(0);
  });
});
