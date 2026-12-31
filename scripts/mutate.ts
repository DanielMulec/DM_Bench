import { argv, cwd, exit, stderr, stdout } from "node:process";
import { parseArgs } from "node:util";

import { readMutations, tryMutation } from "./mutate/mutations.ts";
import { endingSignals, exitCodeOf, runToEnd } from "./run-to-end.ts";
import { holdSoloLock } from "./solo/hold.ts";

const usage = `Proves that tests can fail: breaks a file, runs the tests and puts the file back, for each
mutation of a list. Exits 1 unless the tests failed, so killed, every one.

node scripts/mutate.ts <mutations.json> [--show-output] [--limit <seconds>] -- <test command...>

The list is JSON: [{ "name": "...", "file": "...", "old": "...", "new": "..." }], where "old"
stands in the file exactly once. Tests that do not end count as an error, not as a kill: within the
limit, or by default five times what they took unbroken and at least a minute.`;

const refuse = (reason: string): never => {
  stderr.write(`${reason}\n`);
  return exit(2);
};

const attempt = <A>(work: () => A): A => {
  try {
    return work();
  } catch (error) {
    return refuse(error instanceof Error ? error.message : String(error));
  }
};

const separator = argv.indexOf("--");
const command = separator === -1 ? [] : argv.slice(separator + 1);
const { positionals, values } = attempt(() =>
  parseArgs({
    args: argv.slice(2, separator === -1 ? undefined : separator),
    allowPositionals: true,
    options: { limit: { type: "string" }, "show-output": { type: "boolean", default: false } },
  }),
);
const [list] = positionals;
if (list === undefined || positionals.length > 1 || command.length === 0) {
  refuse(usage);
}

const root = cwd();
const mutations = attempt(() => readMutations(list ?? "", root));

const askedLimit = values.limit === undefined ? undefined : Number(values.limit) * 1000;
if (askedLimit !== undefined && !(askedLimit > 0)) {
  refuse(`--limit is no number of seconds: ${values.limit}`);
}
const longestUnbrokenMillis = 30 * 60_000;

let stoppedBy: number | undefined;
for (const signal of endingSignals) {
  process.on(signal, () => {
    stoppedBy ??= exitCodeOf(signal);
  });
}
const env = await holdSoloLock();
const runTests = (limitMillis: number) =>
  runToEnd(command, {
    env,
    limitMillis,
    stdio: values["show-output"] ? "inherit" : ["ignore", "ignore", "inherit"],
  });

const began = performance.now();
const unbroken = await runTests(askedLimit ?? longestUnbrokenMillis);
const limitMillis = askedLimit ?? Math.max(60_000, 5 * (performance.now() - began));
if (stoppedBy !== undefined) {
  exit(stoppedBy);
}
if (unbroken !== 0) {
  refuse(
    `The tests fail before any mutation, with ${unbroken}, so a failure would prove nothing: ${command.join(" ")}`,
  );
}

let notKilled = 0;
for (const mutation of mutations) {
  const outcome = await tryMutation(mutation, root, () => runTests(limitMillis));
  if (stoppedBy !== undefined) {
    exit(stoppedBy);
  }
  notKilled += outcome === "KILLED" ? 0 : 1;
  stdout.write(`${outcome} ${mutation.name} (${mutation.file})\n`);
}
stdout.write(`${mutations.length - notKilled} of ${mutations.length} mutations killed.\n`);
exit(notKilled === 0 ? 0 : 1);
