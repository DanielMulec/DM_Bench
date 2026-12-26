// Run: node --test .pi/extensions/no-foreground-wait/rules.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { verdict } from "./rules.ts";

const bash = (command: string, timeout?: number) =>
  verdict("bash", timeout === undefined ? { command } : { command, timeout });

test("the command that locked the conversation on 26 December 2026 is blocked", () => {
  const command =
    'herdr agent prompt w25:p1 "$(cat /tmp/msg.txt)" --wait --until idle >/dev/null 2>&1; sleep 25; herdr agent read w25:p1';
  assert.equal(bash(command, 600).kind, "block");
  assert.equal(bash(command).kind, "block");
});

test("waiting herdr commands are blocked wherever a command can start", () => {
  for (const command of [
    "herdr agent wait w1:p1 --until idle",
    "cd x && herdr pane wait-output w1:p1 --match done",
    "out=$(herdr agent prompt w1:p1 hi --wait)",
    "herdr agent attach w1:p1",
  ])
    assert.equal(bash(command).kind, "block", command);
});

test("sending and reading without waiting is allowed", () => {
  for (const command of [
    'herdr agent prompt w1:p1 "hello"',
    "herdr agent read w1:p1 --source recent",
    "herdr agent list",
  ]) {
    assert.equal(bash(command).kind, "allow", command);
  }
});

test("text that only mentions a waiting command is not blocked", () => {
  assert.equal(bash('git commit -m "never run herdr agent prompt --wait"').kind, "allow");
});

test("nothing else is touched: long commands, sleeps and subagent calls pass", () => {
  assert.equal(bash("pnpm check", 600).kind, "allow");
  assert.equal(bash("sleep 30; ls").kind, "allow");
  assert.equal(verdict("subagent_wait", { id: "x" }).kind, "allow");
  assert.equal(verdict("subagent", { agent: "scout", task: "t", async: false }).kind, "allow");
});
