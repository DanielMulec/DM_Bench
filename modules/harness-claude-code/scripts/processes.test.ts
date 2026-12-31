import { assert, describe, it, vi } from "@effect/vitest";
import { Duration, Effect, Exit, Schema } from "effect";
import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

import { endThoseLeft, PrintedProcessId, stillRunning, trackDescendants } from "./processes.ts";
import type { ProcessIdentity } from "./processes.ts";

const fixtureLimitMillis = 10_000;
const testLimit = { timeout: 60_000 };
const shortly = Duration.millis(500);

type Command = readonly [file: string, ...args: ReadonlyArray<string>];

const nodeRuns = (start: string): Command => [
  process.execPath,
  "-e",
  `const { spawn } = require("node:child_process");
   ${start}
   process.stdin.on("end", () => process.exit()).resume();`,
];

/** Starts the command and prints its process's id; ends as its own input does. */
const parentOf = ([file, ...args]: Command): Command =>
  nodeRuns(`
    const options = { stdio: ["pipe", "ignore", "ignore"] };
    const child = spawn(${JSON.stringify(file)}, ${JSON.stringify(args)}, options);
    child.once("spawn", () => console.log(child.pid));
  `);

const grandparentOf = (command: Command): Command => {
  const [file, ...args] = parentOf(command);
  return nodeRuns(
    `spawn(${JSON.stringify(file)}, ${JSON.stringify(args)}, { stdio: ["pipe", "inherit", "inherit"] });`,
  );
};

const sleeps: Command = ["/bin/sleep", "60"];
const sleepsOnceItsParentEnds: Command = ["/bin/sh", "-c", "read line; exec /bin/sleep 60"];

/** What `ps` says of the process, asked apart from the code under test; undefined when there is none. */
const psSays = (what: "command" | "lstart", pid: number): string | undefined => {
  const { error, status, stdout } = spawnSync("/bin/ps", ["-o", `${what}=`, "-p", String(pid)], {
    encoding: "utf8",
    env: { ...process.env, LC_ALL: "C", TZ: "UTC" },
    timeout: fixtureLimitMillis,
  });
  const said = stdout.trim();
  if (error !== undefined || (status !== 0 && said !== "")) {
    throw error ?? new Error(`ps ended with ${String(status)}: ${said}`);
  }
  return said === "" ? undefined : said;
};

/** When the process of that id started; undefined when there is none. */
type ReadsStartTime = (pid: number) => string | undefined;

const startTimeSaid: ReadsStartTime = (pid) => psSays("lstart", pid);

const killGroupOf = (root: ChildProcess) => {
  if (root.pid === undefined) {
    return;
  }
  try {
    process.kill(-root.pid, "SIGKILL");
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) {
      throw error;
    }
  }
};

const decodeProcessId = Schema.decodeUnknownSync(PrintedProcessId);

/**
 * Runs a parent or grandparent of a process that prints its id, all in a process group of their own.
 * The root and that process are killed as the scope closes, and the whole group at once when the
 * process does not become known by its id and start time, or cannot be looked for as the scope closes.
 */
const treeOf = Effect.fnUntraced(function* (
  [file, ...args]: Command,
  readStartTime: ReadsStartTime = startTimeSaid,
) {
  const root = yield* Effect.acquireRelease(
    Effect.sync(() => spawn(file, args, { detached: true, stdio: ["pipe", "pipe", "inherit"] })),
    (started) => Effect.sync(() => started.kill("SIGKILL")),
  );
  const last = yield* Effect.acquireRelease(
    Effect.promise(async () => {
      try {
        const [line] = await once(createInterface({ input: root.stdout }), "line", {
          signal: AbortSignal.timeout(fixtureLimitMillis),
        });
        const pid = decodeProcessId(line);
        const startedAt = readStartTime(pid);
        if (startedAt === undefined) {
          throw new Error(`The process ${pid} was gone before its start time was read.`);
        }
        return { pid, startedAt };
      } catch (error) {
        killGroupOf(root);
        throw error;
      }
    }),
    ({ pid, startedAt }) =>
      Effect.sync(() => {
        try {
          if (readStartTime(pid) === startedAt) {
            process.kill(pid, "SIGKILL");
          }
        } catch (error) {
          killGroupOf(root);
          throw error;
        }
      }),
  );
  const endRoot = Effect.promise(async () => {
    const ended = once(root, "exit", { signal: AbortSignal.timeout(fixtureLimitMillis) });
    root.kill("SIGKILL");
    await ended;
  });
  return { root, lastId: last.pid, endRoot };
}, Effect.uninterruptible);

/** Has the code under test find a `ps` that fails at its call of that number, counted from now. */
const psFailsAtCall = Effect.fnUntraced(function* (failing: number) {
  const folder = yield* Effect.acquireRelease(
    Effect.sync(() => mkdtempSync(join(tmpdir(), "dm-bench-ps-"))),
    (made) => Effect.sync(() => rmSync(made, { recursive: true, force: true })),
  );
  writeFileSync(
    join(folder, "ps"),
    `#!/bin/sh
echo call >> "$0.calls"
[ "$(grep -c call "$0.calls")" -eq ${failing} ] && exit 1
exec /bin/ps "$@"
`,
    { mode: 0o755 },
  );
  yield* Effect.acquireRelease(
    Effect.sync(() => vi.stubEnv("PATH", `${folder}:${process.env["PATH"] ?? ""}`)),
    () => Effect.sync(() => vi.unstubAllEnvs()),
  );
});

const idsOf = (seen: ReadonlyArray<ProcessIdentity>) => seen.map(({ pid }) => pid);

const twoLeftBehind = Effect.gen(function* () {
  const trees = [yield* treeOf(parentOf(sleeps)), yield* treeOf(parentOf(sleeps))];
  const left = trees.flatMap(({ root }) => trackDescendants(root).capture());
  for (const { endRoot } of trees) {
    yield* endRoot;
  }
  assert.deepStrictEqual(
    idsOf(left),
    trees.map(({ lastId }) => lastId),
  );
  return left;
});

describe("the processes a killed one had started", () => {
  it.live(
    "are named as having outlived it, and killed",
    () =>
      Effect.gen(function* () {
        const { endRoot, lastId, root } = yield* treeOf(parentOf(sleeps));
        const descendants = trackDescendants(root);
        const below = descendants.capture();

        yield* descendants.endAfter(endRoot, shortly);

        assert.deepStrictEqual(
          below.map(({ command, pid }) => ({ command, pid })),
          [{ command: "/bin/sleep 60", pid: lastId }],
        );
        assert.deepStrictEqual(descendants.outlived(), below);
        assert.deepStrictEqual(stillRunning(below), []);
        assert.deepStrictEqual(descendants.capture(), []);
      }),
    testLimit,
  );

  it.live(
    "are still known, named and killed once they run another command",
    () =>
      Effect.gen(function* () {
        const { endRoot, lastId, root } = yield* treeOf(parentOf(sleepsOnceItsParentEnds));
        const descendants = trackDescendants(root);
        const below = descendants.capture();
        const runsAnotherCommand = Effect.promise(() =>
          vi.waitUntil(() => psSays("command", lastId) === "/bin/sleep 60", fixtureLimitMillis),
        );

        yield* descendants.endAfter(Effect.andThen(endRoot, runsAnotherCommand), shortly);

        assert.deepStrictEqual(idsOf(below), [lastId]);
        assert.notStrictEqual(below[0]?.command, "/bin/sleep 60");
        assert.deepStrictEqual(descendants.outlived(), below);
        assert.deepStrictEqual(stillRunning(below), []);
      }),
    testLimit,
  );

  it.live(
    "are killed though what had started them ended between two captures",
    () =>
      Effect.gen(function* () {
        const { endRoot, lastId, root } = yield* treeOf(grandparentOf(sleeps));
        const descendants = trackDescendants(root);
        const [between, ...others] = descendants.capture().filter(({ pid }) => pid !== lastId);
        if (between === undefined || others.length > 0) {
          return assert.fail("Not one process stands between the root and the last.");
        }
        process.kill(between.pid, "SIGKILL");
        yield* Effect.promise(() =>
          vi.waitUntil(() => descendants.capture().length === 0, fixtureLimitMillis),
        );

        yield* descendants.endAfter(endRoot, shortly);

        assert.deepStrictEqual(idsOf(descendants.outlived()), [lastId]);
        assert.deepStrictEqual(stillRunning(descendants.outlived()), []);
      }),
    testLimit,
  );

  it.live(
    "are named and killed though the one to be killed did not end, which still fails",
    () =>
      Effect.gen(function* () {
        const { lastId, root } = yield* treeOf(parentOf(sleeps));
        const descendants = trackDescendants(root);

        const ended = yield* Effect.exit(
          descendants.endAfter(Effect.die(new Error("It did not end.")), shortly),
        );

        assert.isTrue(Exit.isFailure(ended));
        assert.deepStrictEqual(idsOf(descendants.outlived()), [lastId]);
        assert.deepStrictEqual(stillRunning(descendants.outlived()), []);
      }),
    testLimit,
  );

  it.live(
    "are all named, and the next one is killed, though one could not be verified and is let be",
    () =>
      Effect.gen(function* () {
        const left = yield* twoLeftBehind;
        yield* psFailsAtCall(2);

        const named = yield* endThoseLeft(left, Duration.zero);

        assert.deepStrictEqual(named, left);
        assert.deepStrictEqual(stillRunning(left), left.slice(0, 1));
      }),
    testLimit,
  );

  it.live(
    "are all named and killed though the look for those left failed",
    () =>
      Effect.gen(function* () {
        const left = yield* twoLeftBehind;
        yield* psFailsAtCall(1);

        const named = yield* endThoseLeft(left, Duration.zero);

        assert.deepStrictEqual(named, left);
        assert.deepStrictEqual(stillRunning(left), []);
      }),
    testLimit,
  );

  it.live(
    "are no later process that was given the id of one",
    () =>
      Effect.gen(function* () {
        const { lastId, root } = yield* treeOf(parentOf(sleeps));
        const below = trackDescendants(root).capture();
        const endedBefore = below.map((each) => ({
          ...each,
          startedAt: "Thu Jan 1 00:00:00 1970",
        }));

        const killed = yield* endThoseLeft(endedBefore, shortly);

        assert.deepStrictEqual(idsOf(below), [lastId]);
        assert.deepStrictEqual(killed, []);
        assert.deepStrictEqual(stillRunning(below), below);
      }),
    testLimit,
  );
});

describe("the processes these tests start", () => {
  it.live.each([
    ["as it starts", 1],
    ["as it is to be killed, once the root has ended", 2],
  ] as const)(
    "are all gone when the last one's start time cannot be read %s",
    ([, failing]) =>
      Effect.gen(function* () {
        const asked: Array<number> = [];
        const failsOnce: ReadsStartTime = (pid) => {
          asked.push(pid);
          if (asked.length === failing) {
            throw new Error("The start time was not read.");
          }
          return startTimeSaid(pid);
        };

        const ran = yield* Effect.exit(
          Effect.scoped(
            Effect.flatMap(treeOf(parentOf(sleeps), failsOnce), ({ endRoot }) => endRoot),
          ),
        );

        const [lastId] = asked;
        assert.isTrue(Exit.isFailure(ran));
        assert.deepStrictEqual(
          asked,
          Array.from({ length: failing }, () => lastId),
        );
        yield* Effect.promise(() =>
          vi.waitUntil(
            () => lastId !== undefined && psSays("lstart", lastId) === undefined,
            fixtureLimitMillis,
          ),
        );
      }),
    testLimit,
  );
});
