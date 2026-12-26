/**
 * DM Bench's Permission Modes and Plan as Claude Code's own modes: the one place that knows
 * Claude Code's modes by name.
 */
import type { PermissionMode as ClaudeCodeMode } from "@anthropic-ai/claude-agent-sdk";
import type { TurnStart } from "@dm-bench/core/host";
import type { PermissionMode } from "@dm-bench/core/shapes";

/** The modes of Claude Code's that DM Bench's Permission Modes are, which it sets a Turn to. */
export const settableModes = ["default", "acceptEdits", "auto", "bypassPermissions"] as const;
export type SettableMode = (typeof settableModes)[number];

// DM Bench's Permission Modes as Claude Code's own.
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
 * The mode Claude Code starts the Turn in: its plan mode when Plan is on, else the Session's
 * Permission Mode. On Full access it is also started with the option that permits bypassing
 * its permissions, with Plan on as well, so that the Turn can go on under Full access once a
 * plan is approved, when the Harness Adapter sets Claude Code to the Session's Permission Mode.
 * A request Claude Code still sends is asked like any other.
 */
export const modeOptions = (
  start: Pick<TurnStart, "permissionMode" | "plan">,
): {
  readonly permissionMode: ClaudeCodeMode;
  readonly allowDangerouslySkipPermissions?: true;
} => ({
  permissionMode: start.plan ? "plan" : claudeCodeMode(start.permissionMode),
  ...(start.permissionMode === "fullAccess" ? { allowDangerouslySkipPermissions: true } : null),
});
