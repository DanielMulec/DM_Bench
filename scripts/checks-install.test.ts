import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import {
  childTimeoutMillis,
  copyWithLinkedPackages,
  repo,
} from "./test-support/working-tree-copies.ts";

const installCheck = (folder: string) => {
  const run = spawnSync(process.execPath, ["scripts/check-install.ts"], {
    cwd: folder,
    encoding: "utf8",
    timeout: childTimeoutMillis,
  });
  return { status: run.status, output: `${run.stdout}${run.stderr}` };
};

describe("the install check", { timeout: 60_000 }, () => {
  it("fails a checkout whose node_modules links to another checkout's packages, and passes this working tree", () => {
    const linked = installCheck(copyWithLinkedPackages());
    const own = installCheck(repo);

    const manifest: unknown = JSON.parse(readFileSync(join(repo, "package.json"), "utf8"));

    expect(manifest).toMatchObject({
      scripts: { "check:static": expect.stringMatching(/^node scripts\/check-install\.ts && /u) },
    });
    expect(linked.output).toContain("rm node_modules && pnpm install");
    expect(linked.status).not.toBe(0);
    expect(own.status, own.output).toBe(0);
  });
});
