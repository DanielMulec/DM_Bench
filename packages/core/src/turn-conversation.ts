import { randomUUID } from "node:crypto";

import type { TurnReport } from "./harness-contract.ts";
import type { ConversationWrite } from "./session-records/changes.ts";

type ConversationReport = Extract<
  TurnReport,
  { readonly _tag: "ConversationBegan" | "ResumePositionMoved" }
>;

/** The conversation as the Harness told of it: another than the one before is a new one of its own. */
export const conversationTold = (
  before: ConversationWrite,
  told: ConversationReport,
): ConversationWrite => {
  const { conversationId } = told;
  const isAnother = before.conversationId !== null && before.conversationId !== conversationId;
  const { harness, id, resumeAt } = isAnother
    ? { harness: before.harness, id: randomUUID(), resumeAt: null }
    : before;
  const settledAt = told._tag === "ResumePositionMoved" ? told.position : resumeAt;
  return { id, harness, conversationId, resumeAt: settledAt };
};
