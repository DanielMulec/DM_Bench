/**
 * The Host program: `node main.ts --port <port> [--data-folder <folder>]
 * [--stop-when-input-ends]`.
 *
 * It takes the Window's access from the environment variable `DM_BENCH_HOST_ACCESS`, which
 * it removes at once so that no process it starts inherits it. It uses `~/.dmbench` as
 * its Data Folder when none is named, and runs until it is told to stop by a signal or,
 * with `--stop-when-input-ends`, until its standard input ends. A Shell starts it that way
 * with a pipe there, which the system closes when the Shell's process is gone, however it
 * ended.
 */
import { startHost } from "@dm-bench/core/host";
import { NodeRuntime } from "@effect/platform-node";
import { Console, Effect, Redacted, Runtime, Schema } from "effect";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { hostModules } from "./modules.ts";

class StartRefused extends Schema.TaggedError<StartRefused, { readonly brand: unique symbol }>()(
  "StartRefused",
  {
    message: Schema.String,
  },
) {}

const accessVariable = "DM_BENCH_HOST_ACCESS";

const readStart = Effect.try({
  try: () => {
    const { values } = parseArgs({
      options: {
        "data-folder": { type: "string" },
        port: { type: "string" },
        "stop-when-input-ends": { type: "boolean", default: false },
      },
      strict: true,
    });
    const port = Number(values.port);
    if (values.port === undefined || !/^\d+$/u.test(values.port) || port > 65_535) {
      throw new Error("Name the port with --port, a whole number from 0 to 65535.");
    }
    const access = process.env[accessVariable];
    delete process.env[accessVariable];
    if (access === undefined || access.length === 0) {
      throw new Error(`Hand the Window's access over in ${accessVariable}.`);
    }
    return {
      dataFolder: values["data-folder"] ?? join(homedir(), ".dmbench"),
      port,
      access: Redacted.make(access),
      stopWhenInputEnds: values["stop-when-input-ends"],
    };
  },
  catch: (cause) =>
    new StartRefused({ message: cause instanceof Error ? cause.message : String(cause) }),
});

// Completes when the standard input ends.
const inputEnds = Effect.callback<void>((resume) => {
  const ended = () => resume(Effect.void);
  process.stdin.once("end", ended).once("close", ended).resume();
  return Effect.sync(() => {
    process.stdin.off("end", ended).off("close", ended).pause();
  });
});

const program = Effect.gen(function* () {
  const { stopWhenInputEnds, ...start } = yield* readStart;
  const host = yield* startHost({ ...start, modules: hostModules });
  yield* Console.log(`DM Bench Host on ${start.dataFolder}, listening on ${host.url}`);
  return yield* stopWhenInputEnds ? inputEnds : Effect.never;
}).pipe(
  Effect.scoped,
  Effect.tapError((error) => Console.error(error.message)),
);

NodeRuntime.runMain(program, {
  disableErrorReporting: true,
  // Being told to stop is how the Host ends: a stop by signal is a clean exit.
  teardown: (exit, onExit) =>
    Runtime.defaultTeardown(exit, (code) => onExit(code === 130 ? 0 : code)),
});
