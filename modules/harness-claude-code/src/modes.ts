import type { PermissionMode as ClaudeCodeMode } from "@anthropic-ai/claude-agent-sdk";
import type { TurnStart } from "@dm-bench/core/host";
import type { PermissionMode } from "@dm-bench/core/shapes";
import { Schema } from "effect";

/**
 * The modes of Claude Code's that the Harness Adapter starts or sets it in: those DM Bench's
 * Permission Modes are, and its plan mode, for Plan.
 */
export const settableModes = [
  "default",
  "acceptEdits",
  "auto",
  "bypassPermissions",
  "plan",
] as const;
export type SettableMode = (typeof settableModes)[number];

/**
 * The modes Claude Code reports it is in, as a turn starts and when it changes (Agent SDK
 * 0.3.357's `PermissionMode`), read where they enter.
 */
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

/** Claude Code's own mode for one of DM Bench's Permission Modes. */
export const claudeCodeMode = (permissionMode: PermissionMode): SettableMode =>
  claudeCodeModes[permissionMode];

/** The Permission Modes the Claude Code Harness Adapter declares, in the order it offers them. */
export const permissionModes: ReadonlyArray<PermissionMode> = [
  "askForApproval",
  "acceptEdits",
  "approveForMe",
  "fullAccess",
];

/**
 * The mode Claude Code starts or goes on in for a Turn: its plan mode when Plan is on, else the
 * Session's Permission Mode. Every process is started with the option that permits bypassing
 * its permissions, whatever mode it starts in, so that a Turn can go on under Full access once a
 * plan is approved, and a next Turn on the same process can be set to Full access, when the
 * Harness Adapter sets Claude Code to the Session's Permission Mode. A request Claude Code still
 * sends is asked like any other.
 */
export const modeOptions = (
  start: Pick<TurnStart, "permissionMode" | "plan">,
): {
  readonly permissionMode: SettableMode & ClaudeCodeMode;
  readonly allowDangerouslySkipPermissions: true;
} => ({
  permissionMode: start.plan ? "plan" : claudeCodeMode(start.permissionMode),
  allowDangerouslySkipPermissions: true,
});
