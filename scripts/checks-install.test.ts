import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { copyWithLinkedPackages, repo, runCheck } from "./test-support/working-tree-copies.ts";

const installCheck = (folder: string) => runCheck(folder, "scripts/check-install.ts");

describe("the install check", () => {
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
