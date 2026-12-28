/**
 * The Host program, a process of its own (ADR 0005). With `--stop-when-input-ends` it ends when
 * its standard input ends: a Shell hands it a pipe there, which the system closes however the
 * Shell's process ended.
 */
import { startHost, usersLoginShell } from "@dm-bench/core/host";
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

const takenFromTheEnvironment = (variable: string): string | undefined => {
  const value = process.env[variable];
  delete process.env[variable];
  return value;
};

const readStart = Effect.try({
  try: () => {
    const { values } = parseArgs({
      options: {
        "data-folder": { type: "string" },
        "no-modules": { type: "boolean", default: false },
        port: { type: "string" },
        "stop-when-input-ends": { type: "boolean", default: false },
      },
      strict: true,
    });
    const port = Number(values.port);
    if (values.port === undefined || !/^\d+$/u.test(values.port) || port > 65_535) {
      throw new Error("Name the port with --port, a whole number from 0 to 65535.");
    }
    const access = takenFromTheEnvironment(accessVariable);
    if (access === undefined || access.length === 0) {
      throw new Error(`Hand the Window's access over in ${accessVariable}.`);
    }
    return {
      dataFolder: values["data-folder"] ?? join(homedir(), ".dmbench"),
      port,
      access: Redacted.make(access),
      ...(values["no-modules"]
        ? { modules: [] }
        : { modules: hostModules, loginShell: usersLoginShell() }),
      stopWhenInputEnds: values["stop-when-input-ends"],
    };
  },
  catch: (cause) =>
    new StartRefused({ message: cause instanceof Error ? cause.message : String(cause) }),
});

const inputEnds = Effect.callback<void>((resume) => {
  const ended = () => resume(Effect.void);
  process.stdin.once("end", ended).once("close", ended).resume();
  return Effect.sync(() => {
    process.stdin.off("end", ended).off("close", ended).pause();
  });
});

const program = Effect.gen(function* () {
  const { stopWhenInputEnds, ...start } = yield* readStart;
  const host = yield* startHost(start);
  yield* Console.log(`DM Bench Host on ${start.dataFolder}, listening on ${host.url}`);
  return yield* stopWhenInputEnds ? inputEnds : Effect.never;
}).pipe(
  Effect.scoped,
  Effect.tapError((error) => Console.error(error.message)),
);

const interruptedExitCode = 130;
const cleanWhenInterrupted = (code: number) => (code === interruptedExitCode ? 0 : code);

NodeRuntime.runMain(program, {
  disableErrorReporting: true,
  teardown: (exit, onExit) =>
    Runtime.defaultTeardown(exit, (code) => onExit(cleanWhenInterrupted(code))),
});
