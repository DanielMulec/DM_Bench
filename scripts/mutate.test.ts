import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text as textOf } from "node:stream/consumers";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

const mutate = join(import.meta.dirname, "mutate.ts");
const source = "export const limit = 10;\nexport const name = 'limit';\n";

let folder = "";
const children: Array<ChildProcess> = [];

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "dm-bench-mutate-test-"));
  writeFileSync(join(folder, "source.ts"), source);
});

afterEach(() => {
  for (const child of children.splice(0)) {
    child.kill("SIGKILL");
  }
  rmSync(folder, { recursive: true, force: true });
});

const copiesKept = () => readdirSync(folder).filter((name) => name.startsWith("dm-bench-mutate-"));
const sourceNow = () => readFileSync(join(folder, "source.ts"), "utf8");
const node = (script: string) => [process.execPath, "-e", script];
const readsSource = 'const text = require("node:fs").readFileSync("source.ts", "utf8");';
const testsTheLimit = node(`${readsSource} process.exitCode = text.includes("limit = 10") ? 0 : 1`);

const mutation = (name: string, old: string, changed: string, file = "source.ts") => ({
  name,
  file,
  old,
  new: changed,
});
const standsStillOnceBroken = node(
  `${readsSource} if (!text.includes("limit = 10")) { console.error("broken", process.pid); setInterval(() => {}, 1000); }`,
);
const ignoresSigterm = node(`process.on("SIGTERM", () => {}); ${standsStillOnceBroken[2]}`);
const raisesTheLimit = mutation("raises the limit", "limit = 10", "limit = 11");
const renames = mutation("renames it", "name = 'limit'", "name = 'other'");

const start = (
  mutations: unknown,
  command: ReadonlyArray<string>,
  options: ReadonlyArray<string> = [],
) => {
  writeFileSync(join(folder, "list.json"), JSON.stringify(mutations));
  const child = spawn(process.execPath, [mutate, "list.json", ...options, "--", ...command], {
    cwd: folder,
    detached: true,
    env: { ...process.env, DM_BENCH_SOLO_LOCK_HELD: "1", TMPDIR: folder },
    stdio: "pipe",
  });
  children.push(child);
  const [output, errors] = [textOf(child.stdout), textOf(child.stderr)];
  const ended = once(child, "exit").then(async ([code]: ReadonlyArray<unknown>) => ({
    code,
    output: await output,
    errors: await errors,
  }));
  return { child, ended };
};

describe("scripts/mutate.ts", { timeout: 60_000 }, () => {
  it("tells a mutation the tests catch, and passes when they catch every one", async () => {
    const { code, output } = await start([raisesTheLimit], testsTheLimit).ended;

    expect(output).toContain("KILLED raises the limit (source.ts)");
    expect(code).toBe(0);
    expect(sourceNow()).toBe(source);
  });

  it("goes on past a mutation the tests miss, and fails", async () => {
    const { code, output } = await start([renames, raisesTheLimit], testsTheLimit).ended;

    expect(output).toContain("SURVIVED renames it (source.ts)");
    expect(output).toContain("KILLED raises the limit (source.ts)");
    expect(output).toContain("1 of 2 mutations killed.");
    expect(code).toBe(1);
    await expect.poll(copiesKept, { timeout: 10_000 }).toEqual([]);
    expect(sourceNow()).toBe(source);
  });

  it("counts tests that a signal ended as an error, not as a kill", async () => {
    const endedByASignal = node(
      `${readsSource} if (!text.includes("limit = 10")) process.kill(process.pid, "SIGKILL")`,
    );

    const { code, output } = await start([raisesTheLimit], endedByASignal).ended;

    expect(output).toContain("ERROR raises the limit (source.ts)");
    expect(code).toBe(1);
    expect(sourceNow()).toBe(source);
  });

  it("runs nothing where an old text is missing, is there twice or lies outside the folder", async () => {
    const list = [
      raisesTheLimit,
      mutation("is missing", "limit = 12", "limit = 13"),
      mutation("is there twice", "export const", "const"),
      mutation("is outside", "a", "b", "../elsewhere.ts"),
      mutation("changes nothing", "limit = 10", "limit = 10"),
    ];

    const { code, errors, output } = await start(list, node('console.error("the tests ran")'))
      .ended;

    expect(errors).toContain('"is missing": the old text is 0 times in source.ts, not once');
    expect(errors).toContain('"is there twice": the old text is 2 times in source.ts, not once');
    expect(errors).toContain('"is outside": ../elsewhere.ts is outside this checkout');
    expect(errors).toContain('"changes nothing": the new text is the old one');
    expect(errors).not.toContain("the tests ran");
    expect(output).toBe("");
    expect(code).toBe(2);
  });

  it("refuses a list of another shape, an empty one, and tests that fail unbroken", async () => {
    const shapeless = await start([{ name: "no file", old: "a", new: "b" }], testsTheLimit).ended;
    const empty = await start([], testsTheLimit).ended;
    const failing = await start([raisesTheLimit], node("process.exitCode = 1")).ended;

    expect([shapeless.code, empty.code, failing.code]).toEqual([2, 2, 2]);
    expect(shapeless.errors).toContain("file");
    expect(failing.errors).toContain("The tests fail before any mutation");
    expect(failing.output).toBe("");
  });

  it.each(["SIGINT", "SIGTERM"] as const)("puts the file back on %s", async (signal) => {
    const { child, ended } = start([raisesTheLimit], standsStillOnceBroken);
    await once(child.stderr, "data");
    const broken = sourceNow();

    child.kill(signal);
    const { code, output } = await ended;

    expect(broken).toContain("limit = 11");
    expect(code).toBe(signal === "SIGINT" ? 130 : 143);
    expect(output).toBe("");
    expect(sourceNow()).toBe(source);
  });

  it("puts the file back when it is killed with its whole group", async () => {
    const { child, ended } = start([raisesTheLimit], standsStillOnceBroken);
    await once(child.stderr, "data");
    const broken = sourceNow();

    process.kill(-(child.pid ?? 0), "SIGKILL");
    await ended;

    expect(broken).toContain("limit = 11");
    await expect.poll(sourceNow, { timeout: 10_000 }).toBe(source);
    await expect.poll(copiesKept, { timeout: 10_000 }).toEqual([]);
  });

  it("ends tests that do not end by themselves, and counts them as an error", async () => {
    const { code, errors, output } = await start([raisesTheLimit], ignoresSigterm, ["--limit", "1"])
      .ended;
    const [, pid] = /broken (\d+)/u.exec(errors) ?? [];

    expect(output).toContain("ERROR raises the limit (source.ts)");
    expect(code).toBe(1);
    expect(() => process.kill(Number(pid), 0)).toThrow(/ESRCH/u);
    expect(sourceNow()).toBe(source);
  });

  it.each(["0", "-1", "soon"])("refuses %j as the limit", async (limit) => {
    const { code, errors } = await start([raisesTheLimit], testsTheLimit, [`--limit=${limit}`])
      .ended;

    expect(errors).toContain("--limit is no number of seconds");
    expect(code).toBe(2);
  });
});
