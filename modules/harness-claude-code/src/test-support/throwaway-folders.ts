import { Effect } from "effect";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export const throwawayFolder = (prefix: string) =>
  Effect.acquireRelease(
    Effect.promise(() => mkdtemp(join(tmpdir(), prefix))),
    (folder) => Effect.promise(() => rm(folder, { recursive: true, force: true })),
  );

export const write = (folder: string, files: Readonly<Record<string, string>>) => {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), content);
  }
};

const testsGitEnvironment = {
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_"))),
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Someone",
  GIT_AUTHOR_EMAIL: "someone@example.com",
  GIT_COMMITTER_NAME: "Someone",
  GIT_COMMITTER_EMAIL: "someone@example.com",
};

export const gitWith =
  (environment: Readonly<Record<string, string>>) =>
  (folder: string, ...args: ReadonlyArray<string>): string =>
    execFileSync("git", args, {
      cwd: folder,
      env: { ...testsGitEnvironment, ...environment },
      encoding: "utf8",
      timeout: 30_000,
    });

export const gitIn = gitWith({});

export const gitYearsAgoIn = gitWith({ GIT_COMMITTER_DATE: "2020-01-01T00:00:00Z" });
