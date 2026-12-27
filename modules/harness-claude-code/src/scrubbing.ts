import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { homedir } from "node:os";
import { dirname } from "node:path";

import type { Entry } from "./recordings.ts";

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

const rejectedLimit = (message: Extract<SDKMessage, { type: "rate_limit_event" }>) => {
  const { rateLimitType, resetsAt, status } = message.rate_limit_info;
  return status === "rejected"
    ? [
        {
          type: message.type,
          uuid: message.uuid,
          session_id: message.session_id,
          rate_limit_info: {
            status,
            ...(resetsAt === undefined ? null : { resetsAt }),
            ...(rateLimitType === undefined ? null : { rateLimitType }),
          },
        },
      ]
    : [];
};

const isStreamedToolInputPiece = (message: SDKMessage): boolean =>
  message.type === "stream_event" &&
  message.event.type === "content_block_delta" &&
  message.event.delta.type === "input_json_delta";

const tidiedMessage = (message: SDKMessage): ReadonlyArray<object> => {
  const kind = kindOf(message);
  if (kindsLeftOut.has(kind) || kindsLeftOut.has(message.type)) {
    return [];
  }
  if (message.type === "rate_limit_event") {
    return rejectedLimit(message);
  }
  if (isStreamedToolInputPiece(message)) {
    return [];
  }
  if (kind === "system/init") {
    return [Object.fromEntries(Object.entries(message).filter(([key]) => initFieldsKept.has(key)))];
  }
  return [withoutAccountFields(message)];
};

/**
 * A line of a recording as it is written, of a message delivered to a query and of one
 * delivered to a title call alike: without what tells about this Mac's installation or account
 * and not about the scratch folder. It leaves out what lists this Mac's hooks, Skills, Plugins
 * and commands; the account's fields and its usage and limits, apart from a limit that rejects
 * the account, which stops its Turn, of which it keeps the limit and when it resets; of the
 * first message, every field but those that say what the conversation is; and the streamed
 * pieces of a tool call's input, in which a path can be cut in two and so escape the
 * replacement of paths, as the whole input follows in the assistant message.
 * `scripts/record.ts` writes recordings with it, and a test checks every committed recording
 * against it. `recordings/README.md` has the way.
 */
export const tidied = (entry: Entry): ReadonlyArray<object> => {
  if ("out" in entry) {
    return tidiedMessage(entry.out).map((out) => ({ t: entry.t, out }));
  }
  if ("titleOut" in entry) {
    return tidiedMessage(entry.titleOut).map((titleOut) => ({ t: entry.t, titleOut }));
  }
  return [entry];
};

const someonesHome = "/Users/someone";

/** The name of the folder in which Claude Code keeps the conversations of a working folder. */
export const projectFolderName = (workingFolder: string): string =>
  workingFolder.replaceAll(/[^a-zA-Z0-9]/gu, "-");

/**
 * The paths that tell about this Mac, and what a recording says in their place: the scratch
 * folder's, also as Claude Code names its folder of a project after it, the folder that holds
 * it, which Claude Code names when a tool reaches out of the scratch folder, a folder Claude
 * Code was told to keep its own files in, Claude Code's folder for temporary files, which
 * holds the account's number, and the home folder.
 */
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

/**
 * The paths in the text of a recording that tell about the Mac it was made on, or about an
 * account wherever it was made: a home folder other than the one put in place of this Mac's,
 * also as Claude Code names a folder after it, the system's folders for temporary files, and
 * Claude Code's with the account's number.
 */
export const leakedPaths = (text: string): ReadonlyArray<string> => [
  ...(homedir() !== someonesHome && homedir().length > 1 && text.includes(homedir())
    ? [homedir()]
    : []),
  ...leakingPaths.flatMap((pattern) => [...text.matchAll(pattern)].map((match) => match[0])),
];
