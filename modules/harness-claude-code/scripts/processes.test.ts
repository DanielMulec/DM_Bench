import { assert, describe, it, vi } from "@effect/vitest";
import { Duration, Effect } from "effect";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";

import { endThoseLeft, startedBy, stillRunning } from "./processes.ts";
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

/** Starts the command in a group of its own and prints its process's id; ends as its own input does. */
const parentOf = ([file, ...args]: Command): Command =>
  nodeRuns(`
    const options = { detached: true, stdio: ["pipe", "ignore", "ignore"] };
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

/** What `ps` says of the process now, asked apart from the code under test; empty once it is gone. */
const psSays = (what: "command" | "lstart", pid: number): string => {
  try {
    return execFileSync("ps", ["-o", `${what}=`, "-p", String(pid)], {
      encoding: "utf8",
      env: { ...process.env, LC_ALL: "C", TZ: "UTC" },
      timeout: fixtureLimitMillis,
    }).trim();
  } catch {
    return "";
  }
};

const killIfStartedAt = (pid: number, startedAt: string) => {
  if (startedAt !== "" && psSays("lstart", pid) === startedAt) {
    process.kill(pid, "SIGKILL");
  }
};

/** Runs a parent or grandparent of a process that prints its id; both are killed as the scope closes. */
const treeOf = Effect.fnUntraced(function* ([file, ...args]: Command) {
  const root = yield* Effect.acquireRelease(
    Effect.sync(() => spawn(file, args, { stdio: ["pipe", "pipe", "inherit"] })),
    (started) => Effect.sync(() => started.kill("SIGKILL")),
  );
  const child = yield* Effect.acquireRelease(
    Effect.promise(async () => {
      const [line] = await once(createInterface({ input: root.stdout }), "line", {
        signal: AbortSignal.timeout(fixtureLimitMillis),
      });
      const pid = Number(line);
      return { pid, startedAt: psSays("lstart", pid) };
    }),
    ({ pid, startedAt }) => Effect.sync(() => killIfStartedAt(pid, startedAt)),
  );
  const endRoot = Effect.promise(async () => {
    const ended = once(root, "exit", { signal: AbortSignal.timeout(fixtureLimitMillis) });
    root.kill("SIGKILL");
    await ended;
  });
  return { root, lastId: child.pid, endRoot };
}, Effect.uninterruptible);

const idsOf = (seen: ReadonlyArray<ProcessIdentity>) => seen.map(({ pid }) => pid);

describe("the processes a killed one had started", () => {
  it.live(
    "are named as having outlived it, and killed",
    () =>
      Effect.gen(function* () {
        const { endRoot, lastId, root } = yield* treeOf(parentOf(sleeps));
        const started = startedBy(root);
        const below = started.look();
        yield* endRoot;
        const outlivedIt = stillRunning(below);

        const killed = yield* started.endThoseLeft(shortly);

        assert.deepStrictEqual(
          below.map(({ command, pid }) => ({ command, pid })),
          [{ command: "/bin/sleep 60", pid: lastId }],
        );
        assert.deepStrictEqual(outlivedIt, below);
        assert.deepStrictEqual(killed, below);
        assert.deepStrictEqual(stillRunning(below), []);
        assert.deepStrictEqual(started.look(), []);
      }),
    testLimit,
  );

  it.live(
    "are still known, named and killed once they run another command",
    () =>
      Effect.gen(function* () {
        const { endRoot, lastId, root } = yield* treeOf(parentOf(sleepsOnceItsParentEnds));
        const started = startedBy(root);
        const below = started.look();
        yield* endRoot;
        yield* Effect.promise(() =>
          vi.waitUntil(() => psSays("command", lastId) === "/bin/sleep 60", fixtureLimitMillis),
        );

        const killed = yield* started.endThoseLeft(shortly);

        assert.deepStrictEqual(idsOf(below), [lastId]);
        assert.notStrictEqual(below[0]?.command, "/bin/sleep 60");
        assert.deepStrictEqual(killed, below);
        assert.deepStrictEqual(stillRunning(below), []);
      }),
    testLimit,
  );

  it.live(
    "are killed though what had started them ended between two looks",
    () =>
      Effect.gen(function* () {
        const { endRoot, lastId, root } = yield* treeOf(grandparentOf(sleeps));
        const started = startedBy(root);
        const [between, ...others] = started.look().filter(({ pid }) => pid !== lastId);
        if (between === undefined || others.length > 0) {
          return assert.fail("Not one process stands between the root and the last.");
        }
        process.kill(between.pid, "SIGKILL");
        yield* Effect.promise(() =>
          vi.waitUntil(() => started.look().length === 0, fixtureLimitMillis),
        );
        yield* endRoot;

        const killed = yield* started.endThoseLeft(shortly);

        assert.deepStrictEqual(idsOf(killed), [lastId]);
        assert.deepStrictEqual(stillRunning(killed), []);
      }),
    testLimit,
  );

  it.live(
    "are no later process that was given the id of one",
    () =>
      Effect.gen(function* () {
        const { lastId, root } = yield* treeOf(parentOf(sleeps));
        const below = startedBy(root).look();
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
