/**
 * A Session's title in its Harness Conversation: DM Bench writes it there by itself (ADR 0016),
 * so that it shows where the Harness lists its conversations. A Turn that starts a Harness
 * Conversation hands it the title; later, the Core names the Session's newest Harness
 * Conversation through its Harness Adapter when the title differs from the name last written
 * into it. How a Harness Conversation is named is its Harness Adapter's alone.
 */
import { Duration, Effect, Option } from "effect";

import type { HarnessAdapter } from "./harness-contract.ts";
import type { Projects } from "./projects.ts";
import type { SessionRecords } from "./session-records.ts";
import type { SessionId } from "./shapes.ts";
import { fittedTitle } from "./titles.ts";

/** How long a name write is given before it is given up. */
export const nameLimit = Duration.seconds(5);

/** What a name write needs: the Harness Adapter's operation, the Core's records and the Session. */
export interface NameWrite {
  readonly nameConversation: NonNullable<HarnessAdapter["nameConversation"]>;
  readonly projects: Projects["Service"];
  readonly records: SessionRecords["Service"];
  /** The id of the Harness Adapter whose Harness Conversations are named. */
  readonly harness: string;
  readonly sessionId: SessionId;
}

/**
 * Writes the Session's title into its newest Harness Conversation on the Harness, when the
 * Harness has reported its id of that conversation and the title differs from the name last
 * written into it, as a title fits that name, and keeps the name once it is written. A Session without a title, or
 * without such a conversation, has nothing to name. A write that fails, or gives no answer
 * within its limit, goes to the log, and the name last written stays as it was; the Session's
 * title is not touched. Giving a write up ends the wait for it, and what the Harness Adapter
 * does that it cannot call back, such as a file write already handed to the system, may still
 * finish later.
 */
export const writeName = Effect.fnUntraced(function* (write: NameWrite) {
  const found = yield* write.projects.session(write.sessionId);
  const title = Option.isSome(found) ? found.value.title : null;
  const conversation = yield* write.records.conversationNameOf(write.sessionId, write.harness);
  if (
    Option.isNone(found) ||
    title === null ||
    Option.isNone(conversation) ||
    conversation.value.conversationId === null ||
    (conversation.value.nameWritten !== null &&
      fittedTitle(conversation.value.nameWritten) === title)
  ) {
    return;
  }
  const named = yield* Effect.suspend(() =>
    write.nameConversation({
      conversationId: conversation.value.conversationId ?? "",
      workingFolder: found.value.folder,
      name: title,
    }),
  ).pipe(Effect.timeoutOption(nameLimit), Effect.result);
  if (named._tag === "Failure") {
    return yield* Effect.logWarning(
      "The Harness Conversation was not named; it is tried again when the Session's next Turn has ended.",
      named.failure.message,
    );
  }
  if (Option.isNone(named.success)) {
    return yield* Effect.logWarning(
      "Naming the Harness Conversation was given up at its limit; it is tried again when the Session's next Turn has ended.",
    );
  }
  yield* write.records.keepNameWritten(conversation.value.id, title);
});
