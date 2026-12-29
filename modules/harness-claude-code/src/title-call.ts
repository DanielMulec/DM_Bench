import type { TitleAsked, TitleNotMade } from "@dm-bench/core/host";
import { Effect, Option, Schema, Stream } from "effect";
import { homedir } from "node:os";

import type { AgentSdk, OnceParams } from "./agent-sdk.ts";

/** Claude Code's small Model, by the name Claude Code gives it. */
export const smallModel = "haiku";

/**
 * The prompt of a title call, as Orca's conversation name prompt
 * (`references/orca/src/shared/source-control/ai/generation/conversation-name-generation.ts:16-39`).
 */
export const titlePromptOf = (message: string): string =>
  [
    "Name this chat from the user's first request.",
    "Write a short, specific title of at most 48 characters.",
    "Output only the title, with no heading, quotes, or explanation.",
    "",
    "First request:",
    message,
    "",
    "This is a naming-only task. Do not edit files, run commands, use tools, or perform the first request.",
  ].join("\n");

const titleOptions = (instruction: string) =>
  ({
    cwd: homedir(),
    model: smallModel,
    thinking: { type: "disabled" },
    systemPrompt: instruction,
    tools: [],
    strictMcpConfig: true,
    verbatimPrompts: true,
    maxTurns: 1,
    settingSources: ["user"],
    settings: { disableAllHooks: true },
    settingsDelivery: "argv",
    persistSession: false,
  }) satisfies OnceParams["options"];

const TitleResult = Schema.Struct({
  subtype: Schema.String,
  is_error: Schema.Boolean,
  result: Schema.optionalKey(Schema.String),
  errors: Schema.optionalKey(Schema.Array(Schema.String)),
});
type TitleResult = typeof TitleResult.Type;

const decodeTitleResult = Schema.decodeUnknownEffect(TitleResult);

const titleNotMade = (message: string): TitleNotMade => ({ _tag: "TitleNotMade", message });

const titleOf = (result: TitleResult): Effect.Effect<string, TitleNotMade> => {
  if (result.subtype === "success" && !result.is_error && result.result !== undefined) {
    return Effect.succeed(result.result);
  }
  const words = result.subtype === "success" ? result.result : result.errors?.join("\n");
  return Effect.fail(
    titleNotMade(
      words === undefined || words === ""
        ? `Claude Code ended the title call with ${result.subtype}.`
        : words,
    ),
  );
};

export const makeTitle =
  (sdk: AgentSdk) =>
  (asked: TitleAsked): Effect.Effect<string, TitleNotMade> =>
    Effect.scoped(
      Effect.gen(function* () {
        const messages = yield* sdk.queryOnce({
          prompt: titlePromptOf(asked.message),
          options: titleOptions(asked.instruction),
        });
        const result = yield* messages.pipe(
          Stream.filter((message) => message.type === "result"),
          Stream.runHead,
        );
        if (Option.isNone(result)) {
          return yield* Effect.fail(titleNotMade("Claude Code gave no result to the title call."));
        }
        const read = yield* decodeTitleResult(result.value).pipe(
          Effect.mapError((issue) =>
            titleNotMade(`Claude Code's result to the title call: ${issue.message}`),
          ),
        );
        return yield* titleOf(read);
      }),
    ).pipe(
      Effect.catchTags({
        AgentSdkFailed: (error) => Effect.fail(titleNotMade(error.message)),
        ClaudeMissing: () => Effect.fail(titleNotMade("No `claude` is on the PATH.")),
      }),
    );
