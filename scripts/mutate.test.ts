import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text as textOf } from "node:stream/consumers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { guardFile } from "./mutate/guard.ts";
import { tryMutation } from "./mutate/mutations.ts";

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

const copiesKept = () => readdirSync(folder).filter((name) => name.includes("dm-bench-mutate-"));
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

const { CI: _ci, DM_BENCH_SOLO_LOCK_HELD: _held, ...outside } = process.env;

const start = (
  mutations: unknown,
  command: ReadonlyArray<string>,
  options: ReadonlyArray<string> = [],
  environment: Record<string, string> = { DM_BENCH_SOLO_LOCK_HELD: "1" },
) => {
  writeFileSync(join(folder, "list.json"), JSON.stringify(mutations));
  const child = spawn(process.execPath, [mutate, "list.json", ...options, "--", ...command], {
    cwd: folder,
    detached: true,
    env: { ...outside, TMPDIR: folder, ...environment },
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

  it("runs nothing where an old text overlaps itself, or a link leads out of the folder", async () => {
    const elsewhere = mkdtempSync(join(tmpdir(), "dm-bench-mutate-elsewhere-"));
    const theirs = join(elsewhere, "theirs.ts");
    writeFileSync(theirs, source);
    symlinkSync(theirs, join(folder, "linked.ts"));
    symlinkSync(elsewhere, join(folder, "linked"));
    writeFileSync(join(folder, "overlap.ts"), "aaa");
    const list = [
      mutation("overlaps", "aa", "b", "overlap.ts"),
      mutation("is a link", "limit = 10", "limit = 11", "linked.ts"),
      mutation("is in a linked folder", "limit = 10", "limit = 11", "linked/theirs.ts"),
    ];

    const { code, errors } = await start(list, testsTheLimit).ended;
    const theirsNow = readFileSync(theirs, "utf8");
    rmSync(elsewhere, { recursive: true });

    expect(errors).toContain('"overlaps": the old text is 2 times in overlap.ts, not once');
    expect(errors).toContain('"is a link": linked.ts is outside this checkout');
    expect(errors).toContain('"is in a linked folder": linked/theirs.ts is outside this checkout');
    expect(code).toBe(2);
    expect(theirsNow).toBe(source);
  });

  it("breaks the file a link in the folder leads to, and keeps the link and the file's mode", async () => {
    symlinkSync("source.ts", join(folder, "linked.ts"));
    chmodSync(join(folder, "source.ts"), 0o755);

    const { code } = await start(
      [mutation("follows", "limit = 10", "limit = 11", "linked.ts")],
      testsTheLimit,
    ).ended;

    expect(code).toBe(0);
    expect(readFileSync(join(folder, "linked.ts"), "utf8")).toBe(source);
    expect(statSync(join(folder, "source.ts")).mode % 0o1000).toBe(0o755);
    expect(readdirSync(folder).toSorted()).toEqual(["linked.ts", "list.json", "source.ts"]);
  });

  it("makes no mutation whose old text the unbroken run changed", async () => {
    const doublesTheLimit = node(
      `require("node:fs").appendFileSync("source.ts", "// limit = 10\\n"); console.error("ran")`,
    );

    const { code, errors, output } = await start([raisesTheLimit], doublesTheLimit).ended;

    expect(errors.match(/ran/gu)).toHaveLength(1);
    expect(errors).toContain('"raises the limit": the old text is 2 times in source.ts, not once');
    expect(output).toContain("ERROR raises the limit (source.ts)");
    expect(code).toBe(1);
    expect(sourceNow()).toBe(`${source}// limit = 10\n`);
  });

  it("makes the same mutation again and again, each in place for the whole of its tests", async () => {
    const looksTwice = node(
      `const read = () => require("node:fs").readFileSync("source.ts", "utf8").includes("limit = 10");
      const first = read(); setTimeout(() => { process.exitCode = !first && !read() ? 1 : 0; }, 300);`,
    );

    const { code, output } = await start(
      [raisesTheLimit, raisesTheLimit, raisesTheLimit],
      looksTwice,
    ).ended;

    expect(output).toContain("3 of 3 mutations killed.");
    expect(code).toBe(0);
    expect(copiesKept()).toEqual([]);
    expect(sourceNow()).toBe(source);
  });

  it("runs nothing once it is stopped while it waits for the solo lock", async () => {
    const lock = join(folder, "lock");
    const holder = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"]);
    children.push(holder);
    mkdirSync(lock);
    writeFileSync(join(lock, "pid"), `${holder.pid}\n`);
    const { child, ended } = start([raisesTheLimit], node('console.error("the tests ran")'), [], {
      DM_BENCH_SOLO_LOCK: lock,
    });
    await once(child.stderr, "data");

    child.kill("SIGTERM");
    const { code, errors } = await ended;

    expect(code).toBe(143);
    expect(errors).toContain("Waiting for the solo lock");
    expect(errors).not.toContain("the tests ran");
    expect(readFileSync(join(lock, "pid"), "utf8")).toBe(`${holder.pid}\n`);
  });

  it("looks at the files only once it has the solo lock", async () => {
    const lock = join(folder, "lock");
    const holder = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"]);
    children.push(holder);
    mkdirSync(lock);
    writeFileSync(join(lock, "pid"), `${holder.pid}\n`);
    writeFileSync(join(folder, "source.ts"), source.replace("limit = 10", "limit = 11"));
    const { child, ended } = start([raisesTheLimit], testsTheLimit, [], {
      DM_BENCH_SOLO_LOCK: lock,
    });
    await once(child.stderr, "data");

    writeFileSync(join(folder, "source.ts"), source);
    holder.kill("SIGKILL");
    const { code, output } = await ended;

    expect(output).toContain("KILLED raises the limit (source.ts)");
    expect(code).toBe(0);
    expect(existsSync(lock)).toBe(false);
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

  it("goes no further where it cannot put the file back, which its guard then does", async () => {
    const locksTheFolder = node(
      `${readsSource} if (!text.includes("limit = 10")) {
        console.error("broken"); require("node:fs").mkdirSync(".source.ts." + require("node:fs").readdirSync(".").find((name) => name.startsWith("dm-bench-mutate-")));
      }`,
    );

    const { code, errors, output } = await start([raisesTheLimit, renames], locksTheFolder).ended;

    expect(errors.match(/broken/gu)).toHaveLength(1);
    expect(output).toBe("");
    expect(code).toBe(1);
    await expect.poll(sourceNow, { timeout: 10_000 }).toBe(source);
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

  it.each(["0", "-1", "soon", "Infinity", "2147484"])("refuses %j as the limit", async (limit) => {
    const { code, errors } = await start([raisesTheLimit], testsTheLimit, [`--limit=${limit}`])
      .ended;

    expect(errors).toContain("--limit is no number of seconds");
    expect(code).toBe(2);
  });
});

/** Tries a mutation, and does `meanwhile` after the first look at the file, as the guard starts. */
const tried = async (meanwhile: (code: string) => void) => {
  const code = join(folder, "code");
  mkdirSync(code);
  writeFileSync(join(code, "source.ts"), source);
  vi.stubEnv("TMPDIR", folder);
  const runTests = vi.fn(async () => 1);
  const problems: Array<string> = [];
  const trying = tryMutation(raisesTheLimit, code, runTests, (problem) => problems.push(problem));
  const copiesMeanwhile = copiesKept();

  meanwhile(code);
  const outcome = await trying;

  expect(copiesMeanwhile).toHaveLength(1);
  expect(copiesKept()).toEqual([]);
  expect(runTests).not.toHaveBeenCalled();
  return { code, outcome, problems: problems.join("\n") };
};

describe("a mutation that cannot be made once its guard is ready", { timeout: 30_000 }, () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("is an error whose guard has ended, where the file is gone", async () => {
    const { code, outcome, problems } = await tried((folderOfIt) => {
      rmSync(join(folderOfIt, "source.ts"));
    });

    expect([outcome, problems]).toEqual(["ERROR", expect.stringMatching(/raises.*ENOENT/u)]);
    expect(readdirSync(code)).toEqual([]);
  });

  it("is an error whose guard has ended, where the file cannot be written", async () => {
    const { code, outcome, problems } = await tried((folderOfIt) => {
      chmodSync(folderOfIt, 0o500);
    });
    chmodSync(code, 0o700);

    expect([outcome, problems]).toEqual(["ERROR", expect.stringMatching(/raises.*EACCES/u)]);
    expect(readFileSync(join(code, "source.ts"), "utf8")).toBe(source);
  });
});

describe("the guard of a broken file", { timeout: 30_000 }, () => {
  const [before, broken] = [Buffer.from("before"), Buffer.from("broken")];
  const restoreGuard = join(import.meta.dirname, "mutate/restore-guard.ts");

  /** Runs a guard whose runner dies at once, with `now` in the file; gives what is there after it. */
  const afterADeath = async (now: string) => {
    const kept = join(folder, "dm-bench-mutate-kept");
    const file = join(folder, "file.ts");
    mkdirSync(kept);
    writeFileSync(join(kept, "before"), before);
    writeFileSync(join(kept, "broken"), broken);
    writeFileSync(file, now);
    writeFileSync(join(folder, ".file.ts.dm-bench-mutate-kept"), "half a fi");
    const guard = spawn(process.execPath, [restoreGuard, file, kept], {
      stdio: ["ignore", "ignore", "inherit"],
    });
    children.push(guard);
    await once(guard, "exit");
    return { file: readFileSync(file, "utf8"), copies: copiesKept() };
  };

  it("puts a broken file back, leaves one that is back already, and clears up", async () => {
    expect(await afterADeath("broken")).toEqual({ file: "before", copies: [] });
    expect(await afterADeath("before")).toEqual({ file: "before", copies: [] });
  });

  it("leaves a file it does not know as it is, and keeps the copies then", async () => {
    expect(await afterADeath("edited")).toEqual({
      file: "edited",
      copies: ["dm-bench-mutate-kept"],
    });
  });

  it("has ended, with its copies removed, once it is disarmed", async () => {
    const file = join(folder, "file.ts");
    writeFileSync(file, broken);

    const guard = await guardFile(file, before, broken);
    const kept = join(tmpdir(), guard.writer);
    const guarded = existsSync(kept);
    await guard.disarm();

    expect([guarded, existsSync(kept)]).toEqual([true, false]);
    expect(readFileSync(file, "utf8")).toBe("broken");
  });
});
