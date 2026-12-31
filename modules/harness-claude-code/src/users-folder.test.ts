import { assert, describe, it } from "@effect/vitest";
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";

import { refuseTheUsersFolder } from "./test-support/users-folder.ts";

const saysWhereToRunThem = /Run the tests from the repo root: pnpm test <file>/u;

describe("the test Hosts of the Claude Code Harness Adapter", () => {
  it.each([undefined, "", join(homedir(), ".claude"), "/tmp/dm-bench/tests"])(
    "are not made while CLAUDE_CONFIG_DIR is %j",
    (configDir) => {
      assert.throws(() => refuseTheUsersFolder(configDir), saysWhereToRunThem);
    },
  );

  it("are made while it names a folder made for the tests, as it does here", () => {
    refuseTheUsersFolder("/tmp/dm-bench-tests-1/no-claude-config");
    refuseTheUsersFolder(process.env["CLAUDE_CONFIG_DIR"]);
  });

  it("are refused as their module loads, before any test runs", { timeout: 30_000 }, () => {
    const { CLAUDE_CONFIG_DIR: _named, ...environment } = process.env;

    const loaded = spawnSync(
      process.execPath,
      [join(import.meta.dirname, "test-support/adapters.ts")],
      { encoding: "utf8", env: environment, timeout: 20_000 },
    );

    assert.match(loaded.stderr, saysWhereToRunThem);
    assert.strictEqual(loaded.status, 1);
  });
});
