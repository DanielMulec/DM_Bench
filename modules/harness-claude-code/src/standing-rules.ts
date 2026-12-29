import type { PermissionUpdate as ClaudeCodePermissionUpdate } from "@anthropic-ai/claude-agent-sdk";
import { Option, Schema } from "effect";

import { ReportedMode } from "./modes.ts";

const Destination = Schema.Literals([
  "userSettings",
  "projectSettings",
  "localSettings",
  "session",
  "cliArg",
]);

const rulesUpdate = <const Type extends "addRules" | "replaceRules" | "removeRules">(type: Type) =>
  Schema.Struct({
    type: Schema.Literal(type),
    rules: Schema.mutable(
      Schema.Array(
        Schema.Struct({ toolName: Schema.String, ruleContent: Schema.optionalKey(Schema.String) }),
      ),
    ),
    behavior: Schema.Literals(["allow", "deny", "ask"]),
    destination: Destination,
  });

const directoriesUpdate = <const Type extends "addDirectories" | "removeDirectories">(type: Type) =>
  Schema.Struct({
    type: Schema.Literal(type),
    directories: Schema.mutable(Schema.Array(Schema.String)),
    destination: Destination,
  });

// The Agent SDK 0.3.357's `PermissionUpdate` (#97, `sdk.d.ts:2997-3026`).
const PermissionUpdate = Schema.Union([
  rulesUpdate("addRules"),
  rulesUpdate("replaceRules"),
  rulesUpdate("removeRules"),
  Schema.Struct({
    type: Schema.Literal("setMode"),
    mode: ReportedMode,
    destination: Destination,
  }),
  directoriesUpdate("addDirectories"),
  directoriesUpdate("removeDirectories"),
]);

const PermissionUpdates = Schema.mutable(Schema.Array(PermissionUpdate));

// Decoding drops a field it does not know, which could hand a rule back broader than proposed, so
// an update with such a field is refused whole (#97).
const strictly = { onExcessProperty: "error" } as const;

/** The value read as Claude Code's permission updates; none where one is not, to its last field. */
export const decodePermissionUpdates = Schema.decodeUnknownOption(PermissionUpdates, strictly);

const decodeSuppressed = Schema.decodeUnknownOption(Schema.UndefinedOr(Schema.Boolean));
const decodeProposed = Schema.decodeUnknownOption(Schema.UndefinedOr(PermissionUpdates), strictly);

// Claude Code sets `suppressAlwaysAllowRule` where a rule would grant more than the ask, or a
// plugin started the call (#97, Agent SDK 0.3.357, `sdk.d.ts:5995`); T3 Code then offers no session
// answer (`references/t3code/apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:5470-5471`).
/**
 * The rules Claude Code proposed with an ask, none where it proposed none; null where it allows
 * no standing rule for the ask, or sent what is not read as one.
 */
export const standingRulesOf = (
  suggestions: unknown,
  suppressAlwaysAllowRule: unknown,
): Array<ClaudeCodePermissionUpdate> | null => {
  const suppressed = Option.getOrElse(decodeSuppressed(suppressAlwaysAllowRule), () => true);
  if (suppressed === true) {
    return null;
  }
  return Option.match(decodeProposed(suggestions), {
    onNone: () => null,
    onSome: (proposed) => proposed ?? [],
  });
};

// As T3 Code answers "Always allow this session" (#97,
// `references/t3code/apps/server/src/orchestration-v2/Adapters/ClaudeAdapter.ts:5480-5541`).
export const rulesForTheSession = (
  tool: string,
  proposed: ReadonlyArray<ClaudeCodePermissionUpdate>,
): Array<ClaudeCodePermissionUpdate> =>
  proposed.length > 0
    ? proposed.map((rule): ClaudeCodePermissionUpdate => ({ ...rule, destination: "session" }))
    : [
        {
          type: "addRules",
          rules: [{ toolName: tool }],
          behavior: "allow",
          destination: "session",
        },
      ];
