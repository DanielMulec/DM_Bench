/**
 * The names of the Harnesses. Outside a Harness Adapter's package, the registering lists and
 * this file, code never names one (ADRs 0003 and 0010): the `dm-bench/no-harness-name` rule
 * fails on each of these words.
 */
export const harnessNames: ReadonlyArray<string> = ["claude", "codex", "antigravity", "copilot"];
