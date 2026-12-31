import { Effect, Option } from "effect";

import type { Database } from "../database/database.ts";
import type { SessionId } from "../shapes.ts";
import type { RecordStatements } from "./statements.ts";

/** A Session's Harness Conversation with the name DM Bench last wrote into it. */
export interface ConversationName {
  /** DM Bench's own id of the conversation. */
  readonly id: string;
  /** The Harness's own id of the conversation, once the Harness has reported it. */
  readonly conversationId: string | null;
  /** The name last written into it, or it was started with; null while there is none. */
  readonly nameWritten: string | null;
  /** The title that was given up, as no try could write it into the conversation's file; null for none. */
  readonly nameGivenUp: string | null;
}

/** The names of the Harness Conversations, as `SessionRecords` tells and keeps them. */
export const conversationNames = (sql: Database["Service"], statements: RecordStatements) => {
  const of = (sessionId: SessionId, harness: string) =>
    statements.newestConversation({ sessionId, harness }).pipe(
      Effect.map(
        Option.map((row): ConversationName => ({
          id: row.id,
          conversationId: row.conversation_id,
          nameWritten: row.name_written,
          nameGivenUp: row.name_given_up,
        })),
      ),
      Effect.orDie,
    );

  const keepWritten = (conversation: string, name: string | null) =>
    sql`UPDATE harness_conversations SET name_written = ${name} WHERE id = ${conversation}`.pipe(
      Effect.asVoid,
      Effect.orDie,
    );

  const keepGivenUp = (conversation: string, title: string) =>
    sql`UPDATE harness_conversations SET name_given_up = ${title} WHERE id = ${conversation}`.pipe(
      Effect.asVoid,
      Effect.orDie,
    );

  return { of, keepWritten, keepGivenUp };
};
