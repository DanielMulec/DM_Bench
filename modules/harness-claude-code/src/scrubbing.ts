import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { homedir } from "node:os";
import { dirname } from "node:path";

import type { StartUpAnswer } from "./agent-sdk.ts";
import type { Entry } from "./recordings.ts";
import { accountForRecording, keySourceForRecording } from "./sign-in.ts";

const kindsLeftOut = new Set([
  "system/hook_started",
  "system/hook_progress",
  "system/hook_response",
  "system/commands_changed",
]);
const initFieldsKept = new Set([
  "type",
  "subtype",
  "session_id",
  "uuid",
  "cwd",
  "model",
  "permissionMode",
  "claude_code_version",
  "apiKeySource",
  "user_message_uuids",
]);
const accountFields = new Set(["credential_expires_at"]);

const kindOf = (message: object): string => {
  const type = "type" in message ? String(message.type) : "";
  return "subtype" in message ? `${type}/${String(message.subtype)}` : type;
};

const withoutAccountFields = (message: object): object =>
  Object.fromEntries(Object.entries(message).filter(([key]) => !accountFields.has(key)));

const limitFieldsKept = new Set(["status", "rateLimitType"]);
const rejectionFieldsKept = new Set([
  ...limitFieldsKept,
  "resetsAt",
  "overageStatus",
  "isUsingOverage",
  "overageInUse",
]);

const initKept = (message: object): object => {
  const { apiKeySource, ...kept }: { readonly apiKeySource?: unknown } = Object.fromEntries(
    Object.entries(message).filter(([key]) => initFieldsKept.has(key)),
  );
  return typeof apiKeySource === "string"
    ? { ...kept, apiKeySource: keySourceForRecording(apiKeySource) }
    : kept;
};

const accountsLimit = (message: Extract<SDKMessage, { type: "rate_limit_event" }>) => {
  const info = message.rate_limit_info;
  const kept = info.status === "rejected" ? rejectionFieldsKept : limitFieldsKept;
  return {
    type: message.type,
    uuid: message.uuid,
    session_id: message.session_id,
    rate_limit_info: Object.fromEntries(Object.entries(info).filter(([key]) => kept.has(key))),
  };
};

const isStreamedToolInputPiece = (message: SDKMessage): boolean =>
  message.type === "stream_event" &&
  message.event.type === "content_block_delta" &&
  message.event.delta.type === "input_json_delta";

// `/context` prints the conversation's totals and its usage by category, and then lists the
// account's MCP tools, skills, agents and memory files (`slash-context.jsonl`, #72).
const contextHeadings = new Set(["## Context Usage", "### Estimated usage by category"]);

export const printedContextKept = (printed: string): string =>
  printed
    .split(/\n(?=#{2,3} )/u)
    .filter((section) => contextHeadings.has(section.split("\n", 1)[0]?.trim() ?? ""))
    .join("\n")
    .trimEnd();

const contextUsageFieldsKept = new Set([
  "model",
  "total_tokens",
  "raw_max_tokens",
  "percentage",
  "categories",
]);

export const summaryLeftOut =
  "The summary Claude Code wrote as it compacted, left out by the recorder.";

// `/compact` prints `Compacted`, then each hook's report (`slash-compact.jsonl`, #72).
const hookReports = / \w+(?::\w+)? \[[\s\S]*?(?=<\/local-command-stdout>|$)/u;

const printedKept = (stdout: string): string =>
  `<local-command-stdout>${printedContextKept(
    stdout.replace(/^<local-command-stdout>/u, "").replace(/<\/local-command-stdout>$/u, ""),
  )}</local-command-stdout>`;

const withPrintedContextKept = (message: SDKMessage): object => {
  if (message.type === "result") {
    return "local_command" in message &&
      message.local_command === "context" &&
      message.subtype === "success"
      ? { ...message, result: printedContextKept(message.result) }
      : message;
  }
  if (message.type !== "assistant" || !("context_usage" in message)) {
    return message;
  }
  const usage: unknown = message.context_usage;
  const source: unknown = "local_command_source" in message ? message.local_command_source : null;
  return {
    ...message,
    message: {
      ...message.message,
      content: message.message.content.map((block) =>
        block.type === "text" ? { ...block, text: printedContextKept(block.text) } : block,
      ),
    },
    context_usage:
      typeof usage === "object" && usage !== null
        ? Object.fromEntries(
            Object.entries(usage).filter(([key]) => contextUsageFieldsKept.has(key)),
          )
        : usage,
    ...(typeof source === "string" ? { local_command_source: printedKept(source) } : null),
  };
};

const withUsersCopiesTidied = (message: SDKMessage): SDKMessage => {
  if (message.type !== "user") {
    return message;
  }
  if ("isSynthetic" in message && message.isSynthetic === true) {
    return { ...message, message: { ...message.message, content: summaryLeftOut } };
  }
  const { content } = message.message;
  return "local_command_run" in message && typeof content === "string"
    ? { ...message, message: { ...message.message, content: content.replace(hookReports, "") } }
    : message;
};

const tidiedMessage = (message: SDKMessage): ReadonlyArray<object> => {
  const kind = kindOf(message);
  if (kindsLeftOut.has(kind) || kindsLeftOut.has(message.type)) {
    return [];
  }
  if (message.type === "rate_limit_event") {
    return [accountsLimit(message)];
  }
  if (isStreamedToolInputPiece(message)) {
    return [];
  }
  if (kind === "system/init") {
    return [initKept(message)];
  }
  return [withoutAccountFields(withPrintedContextKept(withUsersCopiesTidied(message)))];
};

// Of a start-up answer's commands, Claude Code's own and those the scratch folder's own files
// gave it, by their names; the user's own commands, skills and plugins are left out (#68).
const withOnlyOwnCommands = (
  answer: StartUpAnswer,
  foldersOwnCommands: ReadonlySet<string>,
): StartUpAnswer =>
  answer.commands === undefined
    ? answer
    : {
        ...answer,
        commands: answer.commands.filter(
          (command) => command.builtin === true || foldersOwnCommands.has(command.name),
        ),
      };

export const tidied = (
  entry: Entry,
  foldersOwnCommands: ReadonlySet<string> = new Set(),
): ReadonlyArray<object> => {
  if ("startUp" in entry) {
    const { account, ...startUp } = withOnlyOwnCommands(entry.startUp, foldersOwnCommands);
    return [
      {
        t: entry.t,
        startUp: {
          ...startUp,
          ...(account === undefined ? null : { account: accountForRecording(account) }),
        },
      },
    ];
  }
  if ("out" in entry) {
    return tidiedMessage(entry.out).map((out) => ({ t: entry.t, out }));
  }
  if ("titleOut" in entry) {
    return tidiedMessage(entry.titleOut).map((titleOut) => ({ t: entry.t, titleOut }));
  }
  return [entry];
};

const someonesHome = "/Users/someone";

export const projectFolderName = (workingFolder: string): string =>
  workingFolder.replaceAll(/[^a-zA-Z0-9]/gu, "-");

export const replacements = (
  workingFolder: ReadonlyArray<string>,
): ReadonlyArray<readonly [string, string]> => [
  ...workingFolder.flatMap((path) => [
    [path, "/scratch/work"] as const,
    [projectFolderName(path), "-scratch-work"] as const,
  ]),
  ...workingFolder.map((path) => [dirname(path), "/scratch"] as const),
  ...(process.env["CLAUDE_CONFIG_DIR"] === undefined
    ? []
    : [[process.env["CLAUDE_CONFIG_DIR"], `${someonesHome}/.claude`] as const]),
  [`/private/tmp/claude-${process.getuid?.() ?? ""}`, "/tmp/claude-someone"] as const,
  [`/tmp/claude-${process.getuid?.() ?? ""}`, "/tmp/claude-someone"] as const,
  [homedir(), someonesHome] as const,
];

const leakingPaths = [
  /\/Users\/(?!someone\b)[^/"\\\s]+/gu,
  /-Users-(?!someone\b)[a-zA-Z0-9]+/gu,
  /\/home\/[^/"\\\s]+/gu,
  /\/private\/[^"\\\s]*/gu,
  /\/var\/folders\/[^"\\\s]*/gu,
  /\/tmp\/claude-\d+/gu,
];

export const leakedPaths = (text: string): ReadonlyArray<string> => [
  ...(homedir() !== someonesHome && homedir().length > 1 && text.includes(homedir())
    ? [homedir()]
    : []),
  ...leakingPaths.flatMap((pattern) => [...text.matchAll(pattern)].map((match) => match[0])),
];
