// What the session Daniel talks to may not run in the foreground. Pure, so `node --test` can check it.
// The rule and its reason: docs/agents/subagents.md, "No waiting in the foreground".

export const MAX_FOREGROUND_SECONDS = 60;
export const MAX_SLEEP_SECONDS = 5;

export type Verdict =
  | { kind: "allow" }
  | { kind: "limit"; timeout: number }
  | { kind: "block"; reason: string };

const HOW =
  "Send without waiting, return to Daniel, and read the result in a later short call; " +
  "a one-off subagent_schedule can wake you. Long work of your own goes to a background subagent. " +
  "See docs/agents/subagents.md, \"No waiting in the foreground\".";

// Where a shell command can start: line start, after ; & | ( ` or $(, or after do/then.
const AT_COMMAND = String.raw`(?:^|[\n;&|(\x60]|\$\(|\bdo\s|\bthen\s)\s*`;

const WAITING_COMMANDS: ReadonlyArray<readonly [RegExp, string]> = [
  [new RegExp(AT_COMMAND + String.raw`herdr\b[^\n;&|]*\s--wait\b`), "herdr … --wait"],
  [new RegExp(AT_COMMAND + String.raw`herdr\s+agent\s+(?:wait|attach)\b`), "herdr agent wait/attach"],
  [new RegExp(AT_COMMAND + String.raw`herdr\s+pane\s+wait-output\b`), "herdr pane wait-output"],
];

const SLEEP = new RegExp(AT_COMMAND + String.raw`sleep\s+(\d+(?:\.\d+)?)([smhd]?)(?![\w.])`, "g");
const UNIT_SECONDS: Record<string, number> = { "": 1, s: 1, m: 60, h: 3600, d: 86400 };

function longestSleep(command: string): number {
  let longest = 0;
  for (const match of command.matchAll(SLEEP)) {
    longest = Math.max(longest, Number(match[1]) * (UNIT_SECONDS[match[2] ?? ""] ?? 1));
  }
  return longest;
}

function bashVerdict(input: { command?: unknown; timeout?: unknown }): Verdict {
  const command = typeof input.command === "string" ? input.command : "";
  for (const [pattern, name] of WAITING_COMMANDS) {
    if (pattern.test(command)) {
      return { kind: "block", reason: `Blocked: \`${name}\` waits on another agent and locks the conversation. ${HOW}` };
    }
  }
  const sleep = longestSleep(command);
  if (sleep > MAX_SLEEP_SECONDS) {
    return {
      kind: "block",
      reason: `Blocked: \`sleep\` of ${sleep} s. The foreground allows at most ${MAX_SLEEP_SECONDS} s of sleep. ${HOW}`,
    };
  }
  if (typeof input.timeout === "number" && input.timeout > MAX_FOREGROUND_SECONDS) {
    return {
      kind: "block",
      reason:
        `Blocked: a time limit of ${input.timeout} s. A foreground command gets at most ${MAX_FOREGROUND_SECONDS} s, ` +
        `because the limit is how long Daniel is locked out. ${HOW}`,
    };
  }
  if (typeof input.timeout !== "number") return { kind: "limit", timeout: MAX_FOREGROUND_SECONDS };
  return { kind: "allow" };
}

export function verdict(toolName: string, input: Record<string, unknown>): Verdict {
  if (toolName === "bash") return bashVerdict(input);
  if (toolName === "subagent_wait" && input.nonBlocking !== true) {
    return { kind: "block", reason: `Blocked: subagent_wait blocks until a run finishes. The completion notice wakes you. ${HOW}` };
  }
  if (toolName === "subagent" && input.async === false) {
    return { kind: "block", reason: `Blocked: a subagent with async: false runs in the foreground. Launch it without that field. ${HOW}` };
  }
  return { kind: "allow" };
}
