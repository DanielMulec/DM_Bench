import { Schema } from "effect";
import type { UUID } from "node:crypto";

export const isUuid = (id: string): id is UUID =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(id);

export const ClaudeConversationId = Schema.String.check(
  Schema.makeFilter((id: string) => isUuid(id) || "Claude Code names a conversation by a UUID"),
);
