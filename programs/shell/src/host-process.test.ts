import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { isHostEndedEarly, startHostProcess } from "./host-process.ts";
import type { HostProcess } from "./host-process.ts";

const addressLine = "DM Bench Host on /data, listening on ws://127.0.0.1:4100/connection\n";
const printLater = `setTimeout(() => process.stdout.write(${JSON.stringify(addressLine)}), 200); setTimeout(() => {}, 20000);`;

const failureOf = async (host: HostProcess) => {
  const failure: unknown = await host.address.catch((error: unknown) => error);
  if (!isHostEndedEarly(failure)) {
    throw new Error(`The address did not fail as an early end: ${String(failure)}`);
  }
  return failure;
};

describe("the Host's process", () => {
  let folder = "";
  let logged: Array<string> = [];
  let started: Array<HostProcess> = [];
  let descendantPidFile: string | undefined;

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), "dm-bench-host-process-"));
    logged = [];
    started = [];
    descendantPidFile = undefined;
  });

  afterEach(async () => {
    try {
      await Promise.all(started.map((host) => host.stop()));
      if (descendantPidFile !== undefined) {
        try {
          process.kill(Number(readFileSync(descendantPidFile, "utf8")), "SIGKILL");
          // oxlint-disable-next-line eslint/no-empty -- the process has ended by itself
        } catch {}
      }
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  const startProgram = (source: string) => {
    const program = join(folder, "host.mjs");
    writeFileSync(program, source);
    const host = startHostProcess({
      program,
      dataFolder: folder,
      access: "access",
      noModules: true,
      log: (chunk) => logged.push(Buffer.from(chunk).toString()),
    });
    started.push(host);
    return host;
  };

  it("fails its address with its last lines when it ends before it gives one out", async () => {
    const host = startProgram(
      [
        ...Array.from({ length: 20 }, (_, line) => `process.stderr.write("line ${line}\\n");`),
        String.raw`process.stderr.write("The database holds migration 99, which this DM Bench does not know.\n\n");`,
        "process.exitCode = 3;",
      ].join("\n"),
    );

    const failure = await failureOf(host);

    expect(failure.code).toBe(3);
    expect(failure.message).toBe("The Host ended with 3 before it gave out its address.");
    expect(failure.lastWords.split("\n")).toEqual([
      ...Array.from({ length: 11 }, (_, line) => `line ${line + 9}`),
      "The database holds migration 99, which this DM Bench does not know.",
    ]);
    expect(logged.join("")).toContain("line 0\n");
  });

  it("gives out the address it prints, and has logged what it printed last when it is stopped", async () => {
    const host = startProgram(
      [
        `process.stdout.write(${JSON.stringify(addressLine)});`,
        String.raw`process.stdin.on("end", () => { process.stdout.write("stopped\n"); });`,
        "process.stdin.resume();",
      ].join("\n"),
    );

    await expect(host.address).resolves.toBe("ws://127.0.0.1:4100/connection");
    await host.stop();

    expect(logged.join("")).toContain("stopped\n");
  });

  it("is stopped while it still starts, and its address fails", async () => {
    const host = startProgram(
      [
        String.raw`process.stderr.write("starting\n");`,
        'process.stdin.on("end", () => process.exit(0));',
        "process.stdin.resume();",
      ].join("\n"),
    );
    await expect.poll(() => logged.join(""), { timeout: 5000 }).toContain("starting\n");

    await host.stop();

    const failure = await failureOf(host);
    expect(failure.code).toBe(0);
    expect(failure.lastWords).toBe("starting");
  });

  it("gives out no address it printed after it ended, and waits for its output a bounded time", async () => {
    descendantPidFile = join(folder, "left-child-pid");
    const host = startProgram(
      [
        'import { spawn } from "node:child_process";',
        'import { writeFileSync } from "node:fs";',
        `const child = spawn(process.execPath, ["-e", ${JSON.stringify(printLater)}], {`,
        '  stdio: ["ignore", "inherit", "inherit"],',
        "  detached: true,",
        "});",
        `writeFileSync(${JSON.stringify(descendantPidFile)}, String(child.pid));`,
        "child.unref();",
        "process.exitCode = 1;",
      ].join("\n"),
    );

    const begun = performance.now();
    const failure = await failureOf(host);

    expect(performance.now() - begun).toBeLessThan(5000);
    expect(failure.code).toBe(1);
    expect(failure.lastWords).toContain("listening on ws://127.0.0.1:4100/connection");
  });
});
