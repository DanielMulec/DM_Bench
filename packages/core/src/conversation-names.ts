/**
 * A Session's title in its Harness Conversation: DM Bench writes it there by itself (ADR 0016),
 * so that it shows where the Harness lists its conversations. How a Harness Conversation is
 * named is its Harness Adapter's alone.
 */
import { Duration, Effect, Option } from "effect";

import type { ConversationNotNamed, HarnessAdapter } from "./harness-contract.ts";
import type { Projects } from "./projects.ts";
import type { SessionRecords } from "./session-records.ts";
import type { SessionId } from "./shapes.ts";
import { fittedTitle } from "./titles.ts";

/** How long a name write is given before it is given up. */
export const nameLimit = Duration.seconds(5);

/**
 * How a name is written: into the conversation's file, which needs the id the Harness reported for
 * it, or handed to the Session's open stream, which names the conversation it runs.
 */
export type NameWay =
  | {
      readonly _tag: "file";
      readonly nameConversation: NonNullable<HarnessAdapter["nameConversation"]>;
    }
  | {
      readonly _tag: "stream";
      readonly hand: (name: string) => Effect.Effect<void, ConversationNotNamed>;
    };

export interface NameWrite {
  readonly way: NameWay;
  readonly projects: Projects["Service"];
  readonly records: SessionRecords["Service"];
  /** The id of the Harness Adapter whose Harness Conversations are named. */
  readonly harness: string;
  readonly sessionId: SessionId;
}

const namingOf = (
  way: NameWay,
  conversationId: string | null,
  workingFolder: string,
  name: string,
): Effect.Effect<void, ConversationNotNamed> | undefined => {
  if (way._tag === "stream") {
    return way.hand(name);
  }
  return conversationId === null
    ? undefined
    : way.nameConversation({ conversationId, workingFolder, name });
};

const triedAgain =
  "it is tried again when the Session's title next changes or its stream has ended";

/**
 * Writes the Session's title into its newest Harness Conversation unless it is the fitted name last
 * written. A write that fails or times out goes to the log and keeps that name.
 */
export const writeName = Effect.fnUntraced(function* (write: NameWrite) {
  const found = yield* write.projects.session(write.sessionId);
  const title = Option.isSome(found) ? found.value.title : null;
  const conversation = yield* write.records.conversationNameOf(write.sessionId, write.harness);
  if (
    Option.isNone(found) ||
    title === null ||
    Option.isNone(conversation) ||
    (conversation.value.nameWritten !== null &&
      fittedTitle(conversation.value.nameWritten) === title)
  ) {
    return;
  }
  const naming = namingOf(write.way, conversation.value.conversationId, found.value.folder, title);
  if (naming === undefined) {
    return;
  }
  const named = yield* naming.pipe(Effect.timeoutOption(nameLimit), Effect.result);
  if (named._tag === "Failure") {
    return yield* Effect.logWarning(
      `The Harness Conversation was not named; ${triedAgain}.`,
      named.failure.message,
    );
  }
  if (Option.isNone(named.success)) {
    return yield* Effect.logWarning(
      `Naming the Harness Conversation was given up at its limit; ${triedAgain}.`,
    );
  }
  yield* write.records.keepNameWritten(conversation.value.id, title);
});
