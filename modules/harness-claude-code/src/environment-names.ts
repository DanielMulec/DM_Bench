import type { EnvironmentNames } from "@dm-bench/core/host";

// What Claude Code 2.1.358 sets on a command it runs, and what T3 Code and Orca take out (#117).
const marksOfARunningClaudeCode = [
  "AI_AGENT",
  "CLAUDECODE",
  "CLAUDE_AGENT_SDK_VERSION",
  "CLAUDE_CODE_BRIDGE_SESSION_ID",
  "CLAUDE_CODE_CHILD_NOTES_DIR",
  "CLAUDE_CODE_CHILD_SESSION",
  "CLAUDE_CODE_DESKTOP_APP_VERSION",
  "CLAUDE_CODE_ENTRYPOINT",
  "CLAUDE_CODE_EXECPATH",
  "CLAUDE_CODE_HOST_SESSION_ID",
  "CLAUDE_CODE_MESSAGING_SOCKET",
  "CLAUDE_CODE_MESSAGING_TOKEN",
  "CLAUDE_CODE_SESSION_ATTENDED",
  "CLAUDE_CODE_SESSION_ID",
  "CLAUDE_CODE_STARTER_READS_FOLDER_SETTINGS",
  "CLAUDE_EFFORT",
  "CLAUDE_PID",
];

const marksOfARunningCodex = [
  "CODEX_APPLY_PATCH_PRESERVE_LINE_ENDINGS",
  "CODEX_CI",
  "CODEX_PERMISSION_PROFILE",
  "CODEX_PLUGIN_METRICS_OUTPUT",
  "CODEX_SESSION_ID",
  "CODEX_THREAD_ID",
  "CODEX_TOOL_CALL_ID",
  "CODEX_VERSION",
  "CODEX_WINDOWS_REGISTERED_CORE",
];

export const environmentNames: EnvironmentNames = {
  leftOut: [...marksOfARunningClaudeCode, ...marksOfARunningCodex],
  // The folder Claude Code keeps its sign-in and its conversations in:
  // https://code.claude.com/docs/en/env-vars
  neverFromTheShell: ["CLAUDE_CONFIG_DIR"],
};
