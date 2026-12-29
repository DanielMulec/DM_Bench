import type { ConversationNaming, ConversationNotNamed, HarnessReport } from "@dm-bench/core/host";
import { Deferred, Duration, Effect, Option } from "effect";

import type { AgentSdk } from "./agent-sdk.ts";
import type { StartedQuery } from "./turn-query.ts";

/**
 * Writes the name into a conversation of Claude Code's that no query of the adapter runs: the
 * Agent SDK appends it to the conversation's file.
 */
export const nameConversation =
  (sdk: AgentSdk) =>
  (naming: ConversationNaming): Effect.Effect<void, ConversationNotNamed> =>
    sdk
      .renameSession({
        sessionId: naming.conversationId,
        title: naming.name,
        dir: naming.workingFolder,
      })
      .pipe(
        Effect.mapError((error): ConversationNotNamed => ({
          _tag: "ConversationNotNamed",
          message: error.message,
        })),
      );

const renameLimit = Duration.seconds(5);

/**
 * Hands the name to Claude Code's query once it has started its session, as a rename by the user,
 * and tells how Claude Code answered within `renameLimit`: written, or refused in its words.
 */
export const nameOnQuery = (
  started: Deferred.Deferred<StartedQuery>,
  name: string,
): Effect.Effect<ReadonlyArray<HarnessReport>> =>
  Deferred.await(started).pipe(
    Effect.flatMap((running) =>
      Effect.timeoutOption(running.renameSession(name, running.conversationId), renameLimit),
    ),
    Effect.flatMap(
      Option.match({
        onNone: () =>
          Effect.as(
            Effect.logWarning("Claude Code did not answer the name of its conversation in time."),
            [],
          ),
        onSome: () => Effect.succeed<ReadonlyArray<HarnessReport>>([{ _tag: "NameWritten", name }]),
      }),
    ),
    Effect.catch((error) =>
      Effect.succeed<ReadonlyArray<HarnessReport>>([
        { _tag: "NameRefused", name, message: error.message },
      ]),
    ),
  );
