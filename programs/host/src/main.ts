/**
 * The Host program: `node main.ts --port <port> [--data-folder <folder>]`.
 *
 * It takes the Window's access from the environment variable `DM_BENCH_HOST_ACCESS`, which
 * it removes at once so that no process it starts inherits it. It uses `~/.dmbench` as
 * its Data Folder when none is named, and runs until it is told to stop.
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
      options: { "data-folder": { type: "string" }, port: { type: "string" } },
      strict: true,
    });
    const port = Number(values.port);
    if (values.port === undefined || !Number.isInteger(port) || port < 0 || port > 65_535) {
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
    };
  },
  catch: (cause) =>
    new StartRefused({ message: cause instanceof Error ? cause.message : String(cause) }),
});

const program = Effect.gen(function* () {
  const start = yield* readStart;
  const host = yield* startHost({ ...start, modules: hostModules });
  yield* Console.log(`DM Bench Host on ${start.dataFolder}, listening on ${host.url}`);
  return yield* Effect.never;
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
