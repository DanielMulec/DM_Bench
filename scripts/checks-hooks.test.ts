import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import {
  childTimeoutMillis,
  copies,
  git,
  plant,
  repositoryForTests,
  unusedCheck,
  unusedFile,
} from "./test-support/working-tree-copies.ts";

const commit = (
  copy: string,
  files: Record<string, string>,
  options: ReadonlyArray<string> = ["--message", "Change (#1)"],
  env: Record<string, string> = {},
) => {
  plant(copy, files);
  git(copy, ["add", ...Object.keys(files)]);
  const run = git(copy, ["commit", ...options], env);
  return { status: run.status, output: `${run.stdout}${run.stderr}` };
};

describe("the pre-commit hook", { timeout: 120_000 }, () => {
  const repository = repositoryForTests();

  it("formats the staged files and commits them formatted", () => {
    const { output, status } = commit(repository.folder, {
      "packages/core/src/spacing.ts": "export const   spacing=1\n",
    });

    expect(status, output).toBe(0);
    expect(git(repository.folder, ["show", "HEAD:packages/core/src/spacing.ts"]).stdout).toBe(
      "export const spacing = 1;\n",
    );
  });

  it("blocks a commit that breaks a file outside the commit", () => {
    const shapes = git(repository.folder, ["show", "HEAD:packages/core/src/shapes.ts"]).stdout;

    const { output, status } = commit(repository.folder, {
      "packages/core/src/shapes.ts": shapes.replace(
        "export const connectionPath",
        "export const pathOfTheConnection",
      ),
    });

    expect(output).toContain("connectionPath");
    expect(status).not.toBe(0);
  });

  it("runs no tests", () => {
    const { output, status } = commit(repository.folder, {
      "packages/core/src/fails.test.ts":
        'import { expect, it } from "vite-plus/test";\n\nit("fails", () => {\n  expect(1).toBe(2);\n});\n',
    });

    expect(status, output).toBe(0);
  });

  it("lets through a file that nothing imports, which knip fails", () => {
    const { output, status } = commit(repository.folder, unusedFile);

    const unused = unusedCheck(repository.folder);

    expect(status, output).toBe(0);
    expect(unused.output).toContain("packages/core/src/unused.ts");
    expect(unused.status).not.toBe(0);
  });
});

describe("the commit-msg hook", { timeout: 120_000 }, () => {
  const repository = repositoryForTests();
  const change = { "packages/core/src/spacing.ts": "export const spacing = 1;\n" };
  // A commit whose message is written in the editor, which Git hands over with its comment
  // lines and, with `--verbose`, the scissors line and the diff below it.
  const commitEdited = (
    message: string,
    files: Record<string, string>,
    options: ReadonlyArray<string> = [],
  ) => {
    plant(repository.folder, { ".message": message });
    // The editor `true` leaves the message as it is.
    return commit(
      repository.folder,
      files,
      ["--edit", "--file", ".message", "--cleanup=strip", ...options],
      { GIT_EDITOR: "true" },
    );
  };

  it("rejects a message that names no ticket, and says what is missing", () => {
    const { output, status } = commit(repository.folder, change, [
      "--message",
      "Change the spacing",
    ]);

    expect(output).toContain("names no ticket");
    expect(output).toContain("No ticket: <why>");
    expect(status).not.toBe(0);
    expect(git(repository.folder, ["log", "--format=%s", "-1"]).stdout).toBe("Start (#1)\n");
  });

  it("accepts a message with the ticket's number or a line that says why there is none", () => {
    const numbered = commit(repository.folder, change, [
      "--message",
      "Change the spacing, for the first vertical slice (#12)",
    ]);
    const unticketed = commit(
      repository.folder,
      { "packages/core/src/spacing.ts": "export const spacing = 2;\n" },
      ["--message", "Change the spacing\n\nNo ticket: a typo in a comment"],
    );

    expect(numbered.status, numbered.output).toBe(0);
    expect(unticketed.status, unticketed.output).toBe(0);
    expect(git(repository.folder, ["status", "--porcelain"]).stdout).toBe("");
  });

  it("rejects a message whose only number is in a comment line or below the scissors line", () => {
    const inComment = commitEdited("Change the spacing\n\n# for #12\n", change);
    // With `--verbose`, the change's diff with the number goes below the scissors line.
    const belowScissors = commitEdited(
      "Change the spacing\n",
      { "packages/core/src/spacing.ts": "// for #12\nexport const spacing = 1;\n" },
      ["--verbose"],
    );

    expect(inComment.output).toContain("names no ticket");
    expect(inComment.status).not.toBe(0);
    expect(belowScissors.output).toContain("names no ticket");
    expect(belowScissors.status).not.toBe(0);
  });

  it("reads Git's comment string and its exact scissors line", () => {
    git(repository.folder, ["config", "core.commentString", "//"]);
    const inComment = commitEdited("Change the spacing\n\n// for #12\n", change);
    git(repository.folder, ["config", "--unset", "core.commentString"]);
    const likeScissors = commitEdited("Change the spacing\n# - >8 -\nFor #12\n", change);

    expect(inComment.output).toContain("names no ticket");
    expect(inComment.status).not.toBe(0);
    expect(likeScissors.status, likeScissors.output).toBe(0);
  });

  it("rejects a message that says slice without vertical, by the records' pattern", () => {
    const { output, status } = commit(repository.folder, change, [
      "--message",
      "Build the next slice (#12)",
    ]);

    expect(output).toContain('write "vertical slice"');
    expect(status).not.toBe(0);
  });

  it("runs in a new Git worktree once pnpm install ran there", () => {
    const worktree = join(mkdtempSync(join(tmpdir(), "dm-bench-checks-")), "worktree");
    copies.push(dirname(worktree));
    git(repository.folder, ["worktree", "add", "--quiet", "-b", "elsewhere", worktree]);
    const installed = spawnSync("pnpm", ["install", "--offline", "--frozen-lockfile"], {
      cwd: worktree,
      encoding: "utf8",
      timeout: childTimeoutMillis,
    });

    const { output, status } = commit(worktree, change, ["--message", "Change the spacing"]);

    expect(installed.status, `${installed.stdout}${installed.stderr}`).toBe(0);
    expect(output).toContain("names no ticket");
    expect(status).not.toBe(0);
    git(repository.folder, ["worktree", "remove", "--force", worktree]);
  });

  it("holds Git's own messages for a merge and a revert to the same rule", () => {
    git(repository.folder, ["checkout", "--quiet", "-b", "side"]);
    const onSide = commit(repository.folder, change, [
      "--message",
      "Change the spacing\n\nNo ticket: a planted change",
    ]);
    git(repository.folder, ["checkout", "--quiet", "main"]);
    const merged = git(repository.folder, ["merge", "--no-ff", "--no-edit", "side"]);
    git(repository.folder, ["merge", "--abort"]);
    // Git's revert commits without the hook; its message meets the hook where the revert is
    // committed by `git commit`, as after a conflict.
    git(repository.folder, ["checkout", "--quiet", "side"]);
    git(repository.folder, ["revert", "--no-commit", "HEAD"]);
    const reverted = git(repository.folder, ["commit", "--no-edit"]);

    expect(onSide.status, onSide.output).toBe(0);
    expect(`${merged.stdout}${merged.stderr}`).toContain("names no ticket");
    expect(merged.status).not.toBe(0);
    expect(`${reverted.stdout}${reverted.stderr}`).toContain("names no ticket");
    expect(reverted.status).not.toBe(0);
  });
});
