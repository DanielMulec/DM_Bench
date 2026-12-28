import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { isHostEndedEarly, startHostProcess } from "./host-process.ts";

describe("the Host's process", () => {
  let folder = "";
  let logged: Array<string> = [];

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), "dm-bench-host-process-"));
    logged = [];
  });

  afterEach(() => {
    rmSync(folder, { recursive: true, force: true });
  });

  const startProgram = (source: string) => {
    const program = join(folder, "host.mjs");
    writeFileSync(program, source);
    return startHostProcess({
      program,
      dataFolder: folder,
      access: "access",
      noModules: true,
      log: (chunk) => logged.push(Buffer.from(chunk).toString()),
    });
  };

  it("fails its address with its last lines when it ends before it gives one out", async () => {
    const host = startProgram(
      [
        ...Array.from({ length: 20 }, (_, line) => `process.stdout.write("line ${line}\\n");`),
        String.raw`process.stderr.write("The database holds migration 99, which this DM Bench does not know.\n\n");`,
        "process.exitCode = 3;",
      ].join("\n"),
    );

    const failure: unknown = await host.address.catch((error: unknown) => error);

    expect(isHostEndedEarly(failure)).toBe(true);
    if (!isHostEndedEarly(failure)) {
      return;
    }
    expect(failure.code).toBe(3);
    expect(failure.message).toBe("The Host ended with 3 before it gave out its address.");
    const lastWords = failure.lastWords.split("\n");
    expect(lastWords).toHaveLength(12);
    expect(lastWords.at(-1)).toBe(
      "The database holds migration 99, which this DM Bench does not know.",
    );
    expect(logged.join("")).toContain("line 0\n");
    expect(logged.join("")).toContain("does not know.\n");
  });

  it("gives out the address it prints, and logs what it prints after", async () => {
    const host = startProgram(
      [
        String.raw`process.stdout.write("DM Bench Host on /data, listening on ws://127.0.0.1:4100/connection\n");`,
        String.raw`process.stdin.on("end", () => { process.stdout.write("stopped\n"); });`,
        "process.stdin.resume();",
      ].join("\n"),
    );

    await expect(host.address).resolves.toBe("ws://127.0.0.1:4100/connection");
    await host.stop();
    expect(logged.join("")).toContain("stopped\n");
  });
});
