// Run: node --test .pi/extensions/no-foreground-wait/rules.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_FOREGROUND_SECONDS, verdict } from "./rules.ts";

const bash = (command: string, timeout?: number) => verdict("bash", timeout === undefined ? { command } : { command, timeout });

test("the command that locked the conversation on 26 December 2026 is blocked", () => {
  const command = 'herdr agent prompt w25:p1 "$(cat /tmp/msg.txt)" --wait --until idle >/dev/null 2>&1; sleep 25; herdr agent read w25:p1';
  assert.equal(bash(command, 600).kind, "block");
  assert.equal(bash(command, 30).kind, "block");
});

test("waiting herdr commands are blocked wherever a command can start", () => {
  for (const command of [
    "herdr agent wait w1:p1 --until idle",
    "cd x && herdr pane wait-output w1:p1 --match done",
    "out=$(herdr agent prompt w1:p1 hi --wait)",
    "herdr agent attach w1:p1",
  ]) assert.equal(bash(command, 10).kind, "block", command);
});

test("sending and reading without waiting is allowed", () => {
  for (const command of ['herdr agent prompt w1:p1 "hello"', "herdr agent read w1:p1 --source recent", "herdr agent list"]) {
    assert.equal(bash(command, 20).kind, "allow", command);
  }
});

test("a long sleep is blocked and a short one is not", () => {
  assert.equal(bash("sleep 20; ls", 30).kind, "block");
  assert.equal(bash("for i in 1 2 3; do sleep 30; done", 30).kind, "block");
  assert.equal(bash("ls && sleep 1m", 30).kind, "block");
  assert.equal(bash("sleep 2; ls", 30).kind, "allow");
});

test("text that only mentions a waiting command is not blocked", () => {
  assert.equal(bash('git commit -m "never run herdr agent prompt --wait or sleep 600"', 30).kind, "allow");
  assert.equal(bash("grep -n 'sleep 30' docs/agents/subagents.md", 30).kind, "allow");
});

test("a time limit above the ceiling is blocked, and a missing one is set", () => {
  assert.equal(bash("pnpm check", 600).kind, "block");
  assert.deepEqual(bash("ls"), { kind: "limit", timeout: MAX_FOREGROUND_SECONDS });
  assert.equal(bash("ls", MAX_FOREGROUND_SECONDS).kind, "allow");
});

test("waiting subagent calls are blocked", () => {
  assert.equal(verdict("subagent_wait", { id: "x" }).kind, "block");
  assert.equal(verdict("subagent_wait", { id: "x", nonBlocking: true }).kind, "allow");
  assert.equal(verdict("subagent", { agent: "scout", task: "t", async: false }).kind, "block");
  assert.equal(verdict("subagent", { agent: "scout", task: "t" }).kind, "allow");
  assert.equal(verdict("read", { path: "x" }).kind, "allow");
});
