import { assert, describe, it } from "@effect/vitest";
import { Duration, Effect } from "effect";
import { spawn } from "node:child_process";
import { once } from "node:events";

import { endThoseLeft, processesBelow, stillRunning } from "./processes.ts";

const startsAChildOfAnotherGroup = `
  const child = require("node:child_process").spawn("/bin/sleep", ["60"], { detached: true, stdio: "ignore" });
  child.once("spawn", () => console.log("started"));
  setInterval(() => {}, 1000);
`;

describe("the processes a killed one had started", () => {
  it.live(
    "are named as having outlived it, and killed by the ids they were seen with",
    () =>
      Effect.gen(function* () {
        const parent = yield* Effect.acquireRelease(
          Effect.sync(() =>
            spawn(process.execPath, ["-e", startsAChildOfAnotherGroup], {
              stdio: ["ignore", "pipe", "inherit"],
            }),
          ),
          (started) => Effect.sync(() => started.kill("SIGKILL")),
        );
        yield* Effect.promise(() => once(parent.stdout, "data"));
        const below = processesBelow(parent.pid ?? 0);
        const parentEnded = once(parent, "exit");
        parent.kill("SIGKILL");
        yield* Effect.promise(() => parentEnded);
        const outlivedIt = stillRunning(below);

        const killed = yield* endThoseLeft(below, Duration.millis(500));

        assert.strictEqual(below.length, 1);
        assert.match(below[0] ?? "", /^\d+ \/bin\/sleep 60$/u);
        assert.deepStrictEqual(outlivedIt, below);
        assert.deepStrictEqual(killed, below);
        assert.deepStrictEqual(stillRunning(below), []);
      }),
    { timeout: 40_000 },
  );
});
