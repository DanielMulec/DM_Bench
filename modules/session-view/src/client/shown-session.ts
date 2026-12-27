/**
 * What the session view shows of a Session, worked out from the Session Record as the Host
 * saved it and the messages still on their way: the user's messages, and each Turn with its
 * work and its answer, a message sent into a running Turn among its work, where it was sent.
 * A Session Item of a kind this Client does not know is left out.
 */
import type { HeldRecord } from "@dm-bench/core/client";
import type { SessionItem, SessionItemId, Turn, TurnId } from "@dm-bench/core/shapes";
import { DateTime } from "effect";

/** A message the user sent, shown at once under the id the Client made for it. */
export interface PendingMessage {
  readonly id: SessionItemId;
  readonly text: string;
}

/**
 * One row of a Turn's work: a Session Item, and for a tool call that started a subagent, the
 * rows of that subagent's work. A tool call the Harness asked permission for carries that
 * permission, which is no row of its own: the tool call's row shows how it stands.
 */
export interface WorkRow {
  readonly item: SessionItem;
  readonly subagent: ReadonlyArray<WorkRow>;
  /** The permission the Harness asked for this tool call, or null when it asked none. */
  readonly permission: SessionItem | null;
}

/**
 * A Turn as the session view shows it. While it runs, everything it did so far is its work,
 * in the order it happened, the messages the user sent into it among it. Once it has ended,
 * the text at its end is its answer, the messages the user sent into it and the questions and
 * plans the user answered stay in sight, and the rest is its work, which folds behind one
 * line. The tool call with which the Harness asked a question or presented a plan is not
 * shown: its request is.
 */
export interface ShownTurn {
  readonly _tag: "Turn";
  readonly id: string;
  /** The Turn as saved; undefined until its first save has arrived. */
  readonly turn: Turn | undefined;
  readonly work: ReadonlyArray<WorkRow>;
  /**
   * Once the Turn has ended, what stays in sight when its work folds, in the order it
   * happened: the messages the user sent into it, and the questions and plan approvals the
   * user answered.
   */
  readonly kept: ReadonlyArray<KeptItem>;
  readonly answer: ReadonlyArray<SessionItem>;
}

/**
 * A Session Item of a Turn that stays in sight when its work folds: a message the user sent
 * into the Turn, or a question or a plan approval the user answered, with who asked it.
 */
export interface KeptItem {
  readonly item: SessionItem;
  /** What the subagent that asked was asked to do, or null when the main agent or the user did. */
  readonly subagentTask: string | null;
}

/** A message of the user: saved, or still on its way under the id its Client made. */
interface ShownMessage {
  readonly _tag: "Message";
  readonly id: SessionItemId;
  readonly text: string;
  readonly sending: boolean;
  /** How its Session Item closed, or null while it is open or on its way. */
  readonly closing: SessionItem["closing"];
}

export type ShownEntry = ShownMessage | ShownTurn;

/** Whether a Turn has ended. */
export const turnEnded = (turn: ShownTurn): boolean => (turn.turn?.end ?? null) !== null;

/** How long a Turn that has ended worked, in milliseconds. */
export const workedFor = (turn: Turn): number =>
  turn.end === null
    ? 0
    : DateTime.toEpochMillis(turn.end.at) - DateTime.toEpochMillis(turn.startedAt);

const isKnown = (item: SessionItem): boolean => item.content._tag !== "OtherKind";

// The rows of the work done by the subagent `subagent`, or by the main agent when it is null,
// each tool call with the rows of the subagent it started.
const rowsOf = (
  subagent: string | null,
  bySubagent: ReadonlyMap<string | null, ReadonlyArray<SessionItem>>,
  permissions: ReadonlyMap<string, SessionItem>,
): ReadonlyArray<WorkRow> =>
  (bySubagent.get(subagent) ?? []).map((item) => ({
    item,
    subagent: bySubagent.has(item.id) ? rowsOf(item.id, bySubagent, permissions) : [],
    permission: permissions.get(item.id) ?? null,
  }));

// The items of the work done by each subagent, by its id, and by the main agent under null.
// A subagent whose starting tool call is not among them is shown with the main agent's work.
const groupedBySubagent = (work: ReadonlyArray<SessionItem>) => {
  const ids = new Set<string>(work.map((item) => item.id));
  const grouped = new Map<string | null, Array<SessionItem>>();
  for (const item of work) {
    const subagent = item.subagent === null || !ids.has(item.subagent.id) ? null : item.subagent.id;
    grouped.set(subagent, [...(grouped.get(subagent) ?? []), item]);
  }
  return grouped;
};

// The answer of a Turn that has ended: the main agent's text at its end. A subagent's work
// that came after it does not end the answer; it stays with the work.
const answerOf = (items: ReadonlyArray<SessionItem>): ReadonlyArray<SessionItem> => {
  const answer: Array<SessionItem> = [];
  for (const item of items.toReversed()) {
    if (item.subagent === null && item.content._tag !== "AnswerText") {
      break;
    }
    if (item.subagent === null) {
      answer.unshift(item);
    }
  }
  return answer;
};

/** Whether the Session Item is a question or a plan approval the user answered. */
export const isDecision = (item: SessionItem): boolean =>
  item.content._tag === "HarnessRequest" &&
  item.content.request._tag !== "Permission" &&
  item.content.request.answer !== null;

// The tool calls with which the Harness asked a question or presented a plan, which their
// requests show in their place.
const askingToolCalls = (items: ReadonlyArray<SessionItem>): ReadonlySet<string> =>
  new Set(
    items.flatMap((item) =>
      item.content._tag === "HarnessRequest" && item.content.request._tag !== "Permission"
        ? [item.content.request.toolCall]
        : [],
    ),
  );

// The permissions the Harness asked for tool calls among the items, by the tool call's id.
const permissionsOf = (items: ReadonlyArray<SessionItem>): ReadonlyMap<string, SessionItem> => {
  const calls = new Set<string>(items.map((item) => item.id));
  return new Map(
    items.flatMap((item) =>
      item.content._tag === "HarnessRequest" &&
      item.content.request._tag === "Permission" &&
      calls.has(item.content.request.toolCall)
        ? [[item.content.request.toolCall, item] as const]
        : [],
    ),
  );
};

const shownTurn = (
  id: TurnId,
  turn: Turn | undefined,
  items: ReadonlyArray<SessionItem>,
): ShownTurn => {
  const ended = turn !== undefined && turn.end !== null;
  const asking = askingToolCalls(items);
  const permissions = permissionsOf(items);
  const onTheirCalls = new Set<SessionItem>(permissions.values());
  const shown = items.filter((item) => !asking.has(item.id) && !onTheirCalls.has(item));
  const answer = ended ? answerOf(shown) : [];
  const stays = ended
    ? shown.filter((item) => item.content._tag === "UserMessage" || isDecision(item))
    : [];
  const work = shown.filter((item) => !answer.includes(item) && !stays.includes(item));
  const kept = stays.map((item) => ({ item, subagentTask: taskIn(items, item) }));
  return {
    _tag: "Turn",
    id,
    turn,
    work: rowsOf(null, groupedBySubagent(work), permissions),
    kept,
    answer,
  };
};

/**
 * The Harness Requests that wait for the user's answer, the one the Harness asked first
 * first: it is the one shown, and the others follow once it is answered.
 */
export const waitingRequests = (record: HeldRecord | undefined): ReadonlyArray<SessionItem> =>
  (record?.items ?? []).filter(
    (item) => item.content._tag === "HarnessRequest" && item.closing === null,
  );

// What the subagent that made a Session Item was asked to do, as the items tell it, or null
// for the main agent.
const taskIn = (items: ReadonlyArray<SessionItem>, item: SessionItem): string | null => {
  const started = items.find((other) => other.id === item.subagent?.id);
  return started?.content._tag === "ToolCall" ? started.content.asked : null;
};

/** What the subagent that made a Session Item was asked to do, or null for the main agent. */
export const subagentTask = (record: HeldRecord | undefined, item: SessionItem): string | null =>
  taskIn(record?.items ?? [], item);

/** What the session view shows, in the order it happened, the messages on their way last. */
export const shownSession = (
  record: HeldRecord | undefined,
  pending: ReadonlyArray<PendingMessage>,
): ReadonlyArray<ShownEntry> => {
  const saved = (record?.items ?? []).filter(isKnown);
  const turns = new Map((record?.turns ?? []).map((turn) => [turn.id, turn]));
  // The user's messages, each Turn right after the message that started it, or where its
  // first item is, and the items each Turn holds, a message sent into it among them.
  const entries: Array<ShownMessage | { readonly _tag: "Turn"; readonly id: TurnId }> = [];
  const turnItems = new Map<TurnId, Array<SessionItem>>();
  const startTurn = (id: TurnId) => {
    if (!turnItems.has(id)) {
      turnItems.set(id, []);
      entries.push({ _tag: "Turn", id });
    }
  };
  for (const item of saved) {
    const sentInto =
      item.content._tag === "UserMessage" && item.turnId !== null && turnItems.has(item.turnId);
    if (item.content._tag === "UserMessage" && !sentInto) {
      entries.push({
        _tag: "Message",
        id: item.id,
        text: item.content.text,
        sending: false,
        closing: item.closing,
      });
    }
    if (item.turnId !== null) {
      startTurn(item.turnId);
      if (item.content._tag !== "UserMessage" || sentInto) {
        turnItems.get(item.turnId)?.push(item);
      }
    }
  }
  const savedIds = new Set<string>(saved.map((item) => item.id));
  return [
    ...entries.map((entry) =>
      entry._tag === "Turn"
        ? shownTurn(entry.id, turns.get(entry.id), turnItems.get(entry.id) ?? [])
        : entry,
    ),
    ...pending.flatMap((message): ReadonlyArray<ShownEntry> =>
      savedIds.has(message.id)
        ? []
        : [{ _tag: "Message", id: message.id, text: message.text, sending: true, closing: null }],
    ),
  ];
};
