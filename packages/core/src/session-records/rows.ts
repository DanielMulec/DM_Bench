import { DateTime, Schema } from "effect";

import {
  HarnessStarted,
  ItemClosing,
  ItemContent,
  ItemSubagent,
  NotSentReason,
  PermissionMode,
  SessionItem,
  SessionItemId,
  StopReason,
  Turn,
  TurnChanges,
  TurnConversation,
  TurnEnd,
  TurnEndReason,
  TurnId,
  TurnSnapshots,
  TurnUsage,
} from "../shapes.ts";

export const ItemRow = Schema.Struct({
  id: SessionItemId,
  raw_id: Schema.NullOr(Schema.String),
  turn_id: Schema.NullOr(TurnId),
  closing: Schema.NullOr(ItemClosing),
  position: Schema.Int,
  subagent_id: Schema.NullOr(SessionItemId),
  subagent_parent_id: Schema.NullOr(SessionItemId),
  content: Schema.fromJsonString(ItemContent),
});

export const TurnRow = Schema.Struct({
  id: TurnId,
  started_at: Schema.Int,
  ended_at: Schema.NullOr(Schema.Int),
  end_reason: Schema.NullOr(TurnEndReason),
  end_message: Schema.NullOr(Schema.String),
  stop_reason: Schema.NullOr(Schema.fromJsonString(StopReason)),
  not_sent: Schema.NullOr(Schema.fromJsonString(NotSentReason)),
  usage: Schema.NullOr(Schema.fromJsonString(TurnUsage)),
  snapshots: Schema.NullOr(Schema.fromJsonString(TurnSnapshots)),
  changes: Schema.NullOr(Schema.fromJsonString(TurnChanges)),
  harness_started: Schema.NullOr(Schema.fromJsonString(HarnessStarted)),
  permission_mode: Schema.NullOr(PermissionMode),
  stopping: Schema.Literals([0, 1]),
  conversation: Schema.String,
  harness: Schema.String,
  conversation_id: Schema.NullOr(Schema.String),
});

export const ConversationRow = Schema.Struct({
  id: Schema.String,
  harness: Schema.String,
  conversation_id: Schema.NullOr(Schema.String),
  resume_at: Schema.NullOr(Schema.String),
  name_written: Schema.NullOr(Schema.String),
  title: Schema.NullOr(Schema.String),
  title_revision: Schema.Int,
  title_given_up: Schema.NullOr(Schema.Int),
});

export const toItem = (row: typeof ItemRow.Type) =>
  new SessionItem({
    id: row.id,
    rawId: row.raw_id,
    turnId: row.turn_id,
    closing: row.closing,
    position: row.position,
    subagent:
      row.subagent_id === null
        ? null
        : new ItemSubagent({ id: row.subagent_id, parent: row.subagent_parent_id }),
    content: row.content,
  });

export const toTurn = (row: typeof TurnRow.Type) =>
  new Turn({
    id: row.id,
    conversation: new TurnConversation({
      id: row.conversation,
      harness: row.harness,
      conversationId: row.conversation_id,
    }),
    startedAt: DateTime.makeUnsafe(row.started_at),
    end:
      row.ended_at === null || row.end_reason === null
        ? null
        : new TurnEnd({
            at: DateTime.makeUnsafe(row.ended_at),
            reason: row.end_reason,
            message: row.end_message,
            stopReason: row.stop_reason,
            notSent: row.not_sent,
          }),
    stopping: row.stopping === 1 && row.end_reason === null,
    usage: row.usage,
    snapshots: row.snapshots,
    changes: row.changes,
    harnessStarted: row.harness_started,
    permissionMode: row.permission_mode,
  });

export const encodeContent = Schema.encodeSync(Schema.fromJsonString(ItemContent));
export const encodeUsage = Schema.encodeSync(Schema.NullOr(Schema.fromJsonString(TurnUsage)));
export const encodeSnapshots = Schema.encodeSync(
  Schema.NullOr(Schema.fromJsonString(TurnSnapshots)),
);
export const encodeChanges = Schema.encodeSync(Schema.NullOr(Schema.fromJsonString(TurnChanges)));
export const encodeHarnessStarted = Schema.encodeSync(
  Schema.NullOr(Schema.fromJsonString(HarnessStarted)),
);
export const encodeNotSent = Schema.encodeSync(Schema.NullOr(Schema.fromJsonString(NotSentReason)));
export const encodeStopReason = Schema.encodeSync(Schema.NullOr(Schema.fromJsonString(StopReason)));

export const savedKindOf = (content: ItemContent): string =>
  content._tag === "OtherKind" ? content.kind : content._tag;
