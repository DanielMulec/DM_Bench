/**
 * A Session's title in its Harness Conversation: DM Bench writes it there by itself (ADR 0016),
 * so that it shows where the Harness lists its conversations. How a Harness Conversation is
 * named is its Harness Adapter's alone.
 */
import { Duration, Effect, Option } from "effect";

import type { HarnessAdapter } from "./harness-contract.ts";
import type { Projects } from "./projects.ts";
import type { SessionRecords } from "./session-records.ts";
import type { SessionId } from "./shapes.ts";
import { fittedTitle } from "./titles.ts";

/** How long a name write is given before it is given up. */
export const nameLimit = Duration.seconds(5);

export interface NameWrite {
  readonly nameConversation: NonNullable<HarnessAdapter["nameConversation"]>;
  readonly projects: Projects["Service"];
  readonly records: SessionRecords["Service"];
  /** The id of the Harness Adapter whose Harness Conversations are named. */
  readonly harness: string;
  readonly sessionId: SessionId;
}

/**
 * Writes the Session's title into its newest Harness Conversation when the Harness has reported
 * its id and the title differs from the fitted name last written. A write that fails or times out
 * goes to the log and keeps that name; a file write already handed to the system may still finish.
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
