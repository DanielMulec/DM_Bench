// What the session Daniel talks to may not run in the foreground: a herdr command that waits on an
// agent in another pane. Pure, so `node --test` can check it.
// The rule and its reason: docs/agents/subagents.md, "No waiting on another pane in the foreground".

export type Verdict = { kind: "allow" } | { kind: "block"; reason: string };

const HOW =
  'Send with `herdr agent prompt <pane> "<text>"` and no --wait, return to Daniel, and read the reply ' +
  "with one short `herdr agent read <pane>` later; a one-off subagent_schedule can wake you. " +
  'See docs/agents/subagents.md, "No waiting on another pane in the foreground".';

// Where a shell command can start: line start, after ; & | ( ` or $(, or after do/then.
const AT_COMMAND = String.raw`(?:^|[\n;&|(\x60]|\$\(|\bdo\s|\bthen\s)\s*`;

const WAITING_COMMANDS: ReadonlyArray<readonly [RegExp, string]> = [
  [new RegExp(AT_COMMAND + String.raw`herdr\b[^\n;&|]*\s--wait\b`), "herdr … --wait"],
  [
    new RegExp(AT_COMMAND + String.raw`herdr\s+agent\s+(?:wait|attach)\b`),
    "herdr agent wait/attach",
  ],
  [new RegExp(AT_COMMAND + String.raw`herdr\s+pane\s+wait-output\b`), "herdr pane wait-output"],
];

export function verdict(toolName: string, input: Record<string, unknown>): Verdict {
  if (toolName !== "bash") return { kind: "allow" };
  const command = typeof input.command === "string" ? input.command : "";
  for (const [pattern, name] of WAITING_COMMANDS) {
    if (pattern.test(command)) {
      return {
        kind: "block",
        reason: `Blocked: \`${name}\` waits on an agent in another pane and locks the conversation. ${HOW}`,
      };
    }
  }
  return { kind: "allow" };
}
