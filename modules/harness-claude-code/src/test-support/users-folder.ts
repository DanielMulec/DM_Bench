import { sep } from "node:path";

/**
 * Throws unless `CLAUDE_CONFIG_DIR` names a folder made for the tests, as the repo's root
 * configuration has it do. Vitest started inside a package reads no such configuration, and a Host
 * would then work on the user's own `~/.claude`.
 */
export const refuseTheUsersFolder = (configDir: string | undefined): void => {
  const isForTests = (configDir ?? "")
    .split(sep)
    .some((name) => name.startsWith("dm-bench-tests-"));
  if (!isForTests) {
    throw new Error(
      `CLAUDE_CONFIG_DIR names no folder made for the tests: "${configDir ?? ""}". Run the tests from the repo root: pnpm test <file>`,
    );
  }
};
