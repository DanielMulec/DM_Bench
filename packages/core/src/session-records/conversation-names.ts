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
  /** The `titleRevision` that no try could write into the conversation's file; null for none. */
  readonly nameGivenUp: number | null;
  /** The Session's title, null while it has none. */
  readonly title: string | null;
  /** Tells this title from every other the Session had, also one of the same words. */
  readonly titleRevision: number;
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
          title: row.title,
          titleRevision: row.title_revision,
        })),
      ),
      Effect.orDie,
    );

  const keepWritten = (conversation: string, name: string | null) =>
    sql`UPDATE harness_conversations SET name_written = ${name} WHERE id = ${conversation}`.pipe(
      Effect.asVoid,
      Effect.orDie,
    );

  const keepGivenUp = (conversation: string, titleRevision: number) =>
    sql`UPDATE harness_conversations SET name_given_up = ${titleRevision} WHERE id = ${conversation}`.pipe(
      Effect.asVoid,
      Effect.orDie,
    );

  return { of, keepWritten, keepGivenUp };
};
