import { Schema } from "effect";
import type { UUID } from "node:crypto";

export const isUuid = (id: string): id is UUID =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(id);

const uuidNamed = (what: string) =>
  Schema.String.check(
    Schema.makeFilter((id: string) => isUuid(id) || `Claude Code names ${what} by a UUID`),
  );

/** Claude Code's id of a conversation, which is a UUID. */
export const ClaudeConversationId = uuidNamed("a conversation");

/** Claude Code's id of a message in a conversation, which is a UUID. */
export const ClaudeMessageId = uuidNamed("a message");
