import { sep } from "node:path";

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
