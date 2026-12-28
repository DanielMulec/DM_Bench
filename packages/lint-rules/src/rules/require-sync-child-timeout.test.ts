import { RuleTester } from "vite-plus/lint/plugins-dev";
import { describe, it } from "vite-plus/test";

import { requireSyncChildTimeout } from "./require-sync-child-timeout.ts";

RuleTester.describe = describe;
RuleTester.it = it;

const noTimeout = /has no `timeout`/u;

const named = (code: string) =>
  `import { execFileSync, execSync, spawnSync } from "node:child_process";\n${code}`;

const throughModule = (code: string) =>
  `import * as childProcess from "node:child_process";\n${code}`;

new RuleTester({ languageOptions: { parserOptions: { lang: "ts" } } }).run(
  "require-sync-child-timeout",
  requireSyncChildTimeout,
  {
    valid: [
      {
        name: "execFileSync with a timeout among its options",
        code: named('execFileSync("git", ["status"], { cwd: "/", timeout: 10_000 });'),
      },
      {
        name: "execFileSync with its options in place of the arguments",
        code: named('execFileSync("git", { timeout: 10_000 });'),
      },
      {
        name: "execFileSync with options named by a variable in place of the arguments",
        code: named('const limit = { timeout: 1000 };\nexecFileSync("true", limit);'),
      },
      {
        name: "options with a timeout, asserted as const",
        code: named('execFileSync("true", { timeout: 1000 } as const);'),
      },
      {
        name: "spawnSync with a quoted timeout key",
        code: named('spawnSync("ps", [], { "timeout": 5000 });'),
      },
      { name: "execSync with a timeout", code: named('execSync("ls", { timeout: 5000 });') },
      {
        name: "options spread from a limit the rule cannot see into",
        code: named('spawnSync("codesign", ["-dv"], { encoding: "utf8", ...toolLimit });'),
      },
      {
        name: "options named by a variable",
        code: named('spawnSync("codesign", ["--verify"], toolLimit);'),
      },
      {
        name: "a call through the module's namespace, with a timeout",
        code: throughModule('childProcess.execFileSync("git", [], { timeout: 1000 });'),
      },
      {
        name: "a call through the module's default export, with a timeout",
        code: 'import childProcess from "child_process";\nchildProcess.spawnSync("git", [], { timeout: 1000 });',
      },
      {
        name: "a method of the same name on an object that is not the module",
        code: 'queue.spawnSync("git", ["status"]);',
      },
      {
        name: "a function of the same name from another module",
        code: 'import { spawnSync } from "./workers.ts";\nspawnSync("git");',
      },
      {
        name: "an asynchronous child, left to review",
        code: 'import { execFile } from "node:child_process";\nexecFile("git", ["status"]);',
      },
    ],
    invalid: [
      {
        name: "execFileSync without options",
        code: named('execFileSync("mkfifo", ["told"]);'),
        errors: [noTimeout],
      },
      {
        name: "execFileSync whose options hold no timeout",
        code: named('execFileSync("which", ["git"], { encoding: "utf8" });'),
        errors: [noTimeout],
      },
      {
        name: "options without a timeout, asserted as const",
        code: named('execFileSync("which", ["git"], { encoding: "utf8" } as const);'),
        errors: [noTimeout],
      },
      {
        name: "execFileSync with only its options, holding no timeout",
        code: named('execFileSync("git", { cwd: "/" });'),
        errors: [noTimeout],
      },
      {
        name: "options that are undefined",
        code: named('execFileSync("git", ["status"], undefined);'),
        errors: [noTimeout],
      },
      {
        name: "a timeout of 0, which Node takes as none",
        code: named('spawnSync("ps", [], { timeout: 0 });'),
        errors: [noTimeout],
      },
      {
        name: "a timeout that is undefined",
        code: named('spawnSync("ps", [], { timeout: undefined });'),
        errors: [noTimeout],
      },
      {
        name: "spawnSync with a computed timeout key",
        code: named('spawnSync("ps", [], { [timeout]: 5000 });'),
        errors: [noTimeout],
      },
      { name: "execSync without options", code: named('execSync("ls");'), errors: [noTimeout] },
      {
        name: "an import under another name",
        code: 'import { spawnSync as run } from "node:child_process";\nrun("true");',
        errors: [noTimeout],
      },
      {
        name: "a call through the module's namespace without options",
        code: throughModule('childProcess.spawnSync("git", ["status"]);'),
        errors: [noTimeout],
      },
      {
        name: "a call through the module's namespace by a quoted key",
        code: throughModule('childProcess["spawnSync"]("git", ["status"]);'),
        errors: [noTimeout],
      },
    ],
  },
);
