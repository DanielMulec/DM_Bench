import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, afterEach, beforeAll, expect } from "vite-plus/test";

export const repo = join(import.meta.dirname, "../..");

export const copies: Array<string> = [];

afterEach(() => {
  for (const copy of copies.splice(0)) {
    rmSync(copy, { recursive: true, force: true });
  }
});

export const childTimeoutMillis = 120_000;

export const throwawayFolder = (): string => {
  const folder = mkdtempSync(join(tmpdir(), "dm-bench-checks-"));
  copies.push(folder);
  return folder;
};

const filesOfWorkingTree = (): string => {
  const copy = throwawayFolder();
  const files = execFileSync(
    "git",
    ["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
    { cwd: repo, encoding: "utf8", timeout: childTimeoutMillis },
  )
    .split("\0")
    .filter((file) => file.length > 0 && existsSync(join(repo, file)));
  for (const file of files) {
    mkdirSync(dirname(join(copy, file)), { recursive: true });
    cpSync(join(repo, file), join(copy, file));
  }
  return copy;
};

/**
 * A throwaway copy in which a test plants what a mechanical check must fail on, before it runs the
 * real check there.
 */
export const copyWithLinkedPackages = (): string => {
  const copy = filesOfWorkingTree();
  symlinkSync(join(repo, "node_modules"), join(copy, "node_modules"));
  for (const group of ["packages", "modules", "programs"]) {
    const groupFolder = join(repo, group);
    for (const name of existsSync(groupFolder) ? readdirSync(groupFolder) : []) {
      const installed = join(groupFolder, name, "node_modules");
      if (existsSync(installed)) {
        symlinkSync(installed, join(copy, group, name, "node_modules"));
      }
    }
  }
  return copy;
};

export const plant = (copy: string, files: Record<string, string>) => {
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(dirname(join(copy, file)), { recursive: true });
    writeFileSync(join(copy, file), content);
  }
};

export const git = (copy: string, args: ReadonlyArray<string>, env: Record<string, string> = {}) =>
  spawnSync("git", args, {
    cwd: copy,
    encoding: "utf8",
    env: { ...process.env, ...env },
    timeout: childTimeoutMillis,
  });

const repositoryWithItsHooks = (): string => {
  const copy = filesOfWorkingTree();
  git(copy, ["init", "--quiet", "--initial-branch=main"]);
  git(copy, ["config", "user.name", "Check"]);
  git(copy, ["config", "user.email", "check@example.invalid"]);
  const installed = spawnSync("pnpm", ["install", "--offline", "--frozen-lockfile"], {
    cwd: copy,
    encoding: "utf8",
    timeout: childTimeoutMillis,
  });
  expect(installed.status, `${installed.stdout}${installed.stderr}`).toBe(0);
  git(copy, ["add", "--all"]);
  const started = git(copy, ["commit", "--quiet", "--message", "Start (#1)"]);
  expect(started.status, `${started.stdout}${started.stderr}`).toBe(0);
  git(copy, ["tag", "start"]);
  return copy;
};

export const repositoryForTests = () => {
  const repository = { folder: "" };
  const kept: Array<string> = [];
  beforeAll(() => {
    repository.folder = repositoryWithItsHooks();
    kept.push(...copies.splice(0));
  }, 300_000);
  afterEach(() => {
    git(repository.folder, ["checkout", "--quiet", "--force", "main"]);
    git(repository.folder, ["reset", "--hard", "--quiet", "start"]);
    git(repository.folder, ["clean", "-d", "--force", "--quiet"]);
  });
  afterAll(() => {
    for (const folder of kept) {
      rmSync(folder, { recursive: true, force: true });
    }
  });
  return repository;
};

export const runCheck = (folder: string, script: string) => {
  const run = spawnSync(process.execPath, [script], {
    cwd: folder,
    encoding: "utf8",
    timeout: childTimeoutMillis,
  });
  return { status: run.status, output: `${run.stdout}${run.stderr}` };
};

/** Runs one of this checkout's own executable scripts, without the Pi session that runs the tests. */
export const runScript = (
  script: string,
  args: ReadonlyArray<string>,
  { cwd = repo, session }: { readonly cwd?: string; readonly session?: string } = {},
) => {
  const run = spawnSync(join(repo, "scripts", script), args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, PI_SESSION_FILE: session },
    timeout: childTimeoutMillis,
  });
  return { status: run.status, stdout: run.stdout, stderr: run.stderr };
};

export const unusedCheck = (copy: string) => {
  const run = spawnSync("pnpm", ["run", "check:unused"], {
    cwd: copy,
    encoding: "utf8",
    timeout: childTimeoutMillis,
  });
  return { status: run.status, output: `${run.stdout}${run.stderr}` };
};

export const unusedFile = { "packages/core/src/unused.ts": "export const unused = 1;\n" };

export const withLine = (copy: string, file: string, line: string) => ({
  [file]: `${readFileSync(join(copy, file), "utf8")}${line}\n`,
});
