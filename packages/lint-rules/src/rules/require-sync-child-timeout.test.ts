import { RuleTester } from "vite-plus/lint/plugins-dev";
import { describe, it } from "vite-plus/test";

import { requireSyncChildTimeout } from "./require-sync-child-timeout.ts";

RuleTester.describe = describe;
RuleTester.it = it;

const noLimit = /has no limit/u;

new RuleTester({ languageOptions: { parserOptions: { lang: "ts" } } }).run(
  "require-sync-child-timeout",
  requireSyncChildTimeout,
  {
    valid: [
      {
        name: "execFileSync with a timeout among its options",
        code: 'execFileSync("git", ["status"], { cwd: "/", timeout: 10_000 });',
      },
      {
        name: "execFileSync with its options in place of the arguments",
        code: 'execFileSync("git", { timeout: 10_000 });',
      },
      {
        name: "spawnSync with a quoted timeout key",
        code: 'spawnSync("ps", [], { "timeout": 5000 });',
      },
      { name: "execSync with a timeout", code: 'execSync("ls", { timeout: 5000 });' },
      {
        name: "options spread from a limit the rule cannot see into",
        code: 'spawnSync("codesign", ["-dv"], { encoding: "utf8", ...toolLimit });',
      },
      {
        name: "options named by a variable",
        code: 'spawnSync("codesign", ["--verify"], toolLimit);',
      },
      {
        name: "a call through the module object",
        code: 'childProcess.execFileSync("git", [], { timeout: 1000 });',
      },
      { name: "an asynchronous child, left to review", code: 'execFile("git", ["status"]);' },
    ],
    invalid: [
      {
        name: "execFileSync without options",
        code: 'execFileSync("mkfifo", ["told"]);',
        errors: [noLimit],
      },
      {
        name: "execFileSync whose options hold no timeout",
        code: 'execFileSync("which", ["git"], { encoding: "utf8" });',
        errors: [noLimit],
      },
      {
        name: "execFileSync with only its options, holding no timeout",
        code: 'execFileSync("git", { cwd: "/" });',
        errors: [noLimit],
      },
      {
        name: "spawnSync with a computed timeout key",
        code: 'spawnSync("ps", [], { [timeout]: 5000 });',
        errors: [noLimit],
      },
      { name: "execSync without options", code: 'execSync("ls");', errors: [noLimit] },
      {
        name: "a call through the module object without options",
        code: 'childProcess.spawnSync("git", ["status"]);',
        errors: [noLimit],
      },
    ],
  },
);
