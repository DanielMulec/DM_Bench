/**
 * A Session's title in its Harness Conversation: DM Bench writes it there by itself (ADR 0016),
 * so that it shows where the Harness lists its conversations. How a Harness Conversation is
 * named is its Harness Adapter's alone.
 */
import { Duration, Effect, Option } from "effect";

import type { HarnessAdapter } from "./harness-contract.ts";
import type { Projects } from "./projects.ts";
import type { ConversationName, SessionRecords } from "./session-records.ts";
import type { SessionId } from "./shapes.ts";
import { fittedTitle } from "./titles.ts";

/** How long a name write is given before it is given up. */
export const nameLimit = Duration.seconds(5);

/** What a name write reads and keeps, of one Session's Harness Conversations. */
export interface NameWrite {
  readonly projects: Projects["Service"];
  readonly records: SessionRecords["Service"];
  /** The id of the Harness Adapter whose Harness Conversations are named. */
  readonly harness: string;
  readonly sessionId: SessionId;
}

/** The Session's title, to be written into its newest Harness Conversation. */
export interface NameToWrite {
  readonly title: string;
  readonly workingFolder: string;
  readonly conversation: ConversationName;
}

/**
 * The Session's title and its newest Harness Conversation, unless the title is the fitted name last
 * written into that conversation, or `writtenAhead`, a name written into one not recorded yet.
 */
export const nameToWrite = Effect.fnUntraced(function* (write: NameWrite, writtenAhead?: string) {
  const found = yield* write.projects.session(write.sessionId);
  const title = Option.isSome(found) ? found.value.title : null;
  const conversation = yield* write.records.conversationNameOf(write.sessionId, write.harness);
  const written =
    writtenAhead ?? (Option.isSome(conversation) ? conversation.value.nameWritten : null);
  if (
    Option.isNone(found) ||
    title === null ||
    Option.isNone(conversation) ||
    (written !== null && fittedTitle(written) === title)
  ) {
    return Option.none<NameToWrite>();
  }
  return Option.some<NameToWrite>({
    title,
    workingFolder: found.value.folder,
    conversation: conversation.value,
  });
});

/** The end of the log line of a name write that was not kept. */
export const triedAgain =
  "it is tried again when the Session's title next changes or its stream has ended";

/**
 * Writes the Session's title into its newest Harness Conversation's file once the Harness has
 * reported its id, as `nameToWrite` says. A failure, or a write given up at its limit, goes to the
 * log and keeps the name last written.
 */
export const writeNameIntoFile = Effect.fnUntraced(function* (
  nameConversation: NonNullable<HarnessAdapter["nameConversation"]>,
  write: NameWrite,
) {
  const toWrite = yield* nameToWrite(write);
  if (Option.isNone(toWrite) || toWrite.value.conversation.conversationId === null) {
    return;
  }
  const { conversation, title, workingFolder } = toWrite.value;
  const named = yield* nameConversation({
    conversationId: toWrite.value.conversation.conversationId,
    workingFolder,
    name: title,
  }).pipe(Effect.timeoutOption(nameLimit), Effect.result);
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
  yield* write.records.keepNameWritten(conversation.id, title);
});
