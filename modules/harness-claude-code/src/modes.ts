import type { PermissionMode as ClaudeCodeMode } from "@anthropic-ai/claude-agent-sdk";
import type { TurnStart } from "@dm-bench/core/host";
import type { PermissionMode } from "@dm-bench/core/shapes";
import { Schema } from "effect";

export const settableModes = [
  "default",
  "acceptEdits",
  "auto",
  "bypassPermissions",
  "plan",
] as const;
export type SettableMode = (typeof settableModes)[number];

export const ReportedMode = Schema.Literals([
  "default",
  "acceptEdits",
  "auto",
  "bypassPermissions",
  "plan",
  "dontAsk",
]);
export type ReportedMode = typeof ReportedMode.Type & ClaudeCodeMode;

const claudeCodeModes = {
  askForApproval: "default",
  acceptEdits: "acceptEdits",
  approveForMe: "auto",
  fullAccess: "bypassPermissions",
} as const satisfies Record<PermissionMode, SettableMode & ClaudeCodeMode>;

export const claudeCodeMode = (permissionMode: PermissionMode): SettableMode =>
  claudeCodeModes[permissionMode];

export const permissionModes: ReadonlyArray<PermissionMode> = [
  "askForApproval",
  "acceptEdits",
  "approveForMe",
  "fullAccess",
];

// Only a process of a Session on Full access may bypass permissions, as in T3 Code and Orca
// (#93).
export const modeOptions = (
  start: Pick<TurnStart, "permissionMode" | "plan">,
): {
  readonly permissionMode: SettableMode & ClaudeCodeMode;
  readonly allowDangerouslySkipPermissions?: true;
} => ({
  permissionMode: start.plan ? "plan" : claudeCodeMode(start.permissionMode),
  ...(start.permissionMode === "fullAccess" ? { allowDangerouslySkipPermissions: true } : null),
});
