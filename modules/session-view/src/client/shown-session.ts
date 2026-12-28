import type { HeldRecord } from "@dm-bench/core/client";
import type {
  BackgroundTask,
  SessionItem,
  SessionItemId,
  Todo,
  Turn,
  TurnId,
} from "@dm-bench/core/shapes";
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
  /**
   * What the row is drawn under: its Session Item's id, or for updates of the todo list that
   * follow each other, the first one's, so that the row stays as it is when the next arrives.
   */
  readonly key: string;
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
  /**
   * The main agent's rows of the Turn's work; a subagent's rows stand under the tool call that
   * started it when that call has a work row, and among the main agent's otherwise. Updates of
   * the todo list that follow each other with nothing between them are one row, the last.
   */
  readonly work: ReadonlyArray<WorkRow>;
  /**
   * Once the Turn has ended, what stays in sight when its work folds, in the order it
   * happened: the messages the user sent into it, and the questions and plan approvals the
   * user answered.
   */
  readonly kept: ReadonlyArray<KeptItem>;
  /**
   * Once the Turn has ended, the main agent's text at its end; a subagent's work after it does
   * not end the answer.
   */
  readonly answer: ReadonlyArray<SessionItem>;
  /**
   * For a Turn the Harness started by itself, the Background Task that opened it, wherever its
   * Turn is, or null when the Turn names none or the Client does not hold it.
   */
  readonly openedBy: SessionItem | null;
}

/**
 * A Session Item of a Turn that stays in sight when its work folds: a message the user sent
 * into the Turn, a question or a plan approval the user answered, with who asked it, or a
 * Background Task the Turn started, running or ended.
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

const workRowsOf = (
  subagent: string | null,
  bySubagent: ReadonlyMap<string | null, ReadonlyArray<SessionItem>>,
  permissions: ReadonlyMap<string, SessionItem>,
  keys: ReadonlyMap<string, string>,
): ReadonlyArray<WorkRow> =>
  (bySubagent.get(subagent) ?? []).map((item) => ({
    key: keys.get(item.id) ?? item.id,
    item,
    subagent: bySubagent.has(item.id) ? workRowsOf(item.id, bySubagent, permissions, keys) : [],
    permission: permissions.get(item.id) ?? null,
  }));

const groupedBySubagent = (work: ReadonlyArray<SessionItem>) => {
  const ids = new Set<string>(work.map((item) => item.id));
  const grouped = new Map<string | null, Array<SessionItem>>();
  for (const item of work) {
    const subagent = item.subagent === null || !ids.has(item.subagent.id) ? null : item.subagent.id;
    grouped.set(subagent, [...(grouped.get(subagent) ?? []), item]);
  }
  return grouped;
};

const answerOf = (items: ReadonlyArray<SessionItem>): ReadonlyArray<SessionItem> => {
  const answer: Array<SessionItem> = [];
  for (const item of items.toReversed()) {
    if (isTask(item)) {
      continue;
    }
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

const askingToolCalls = (items: ReadonlyArray<SessionItem>): ReadonlySet<string> =>
  new Set(
    items.flatMap((item) =>
      item.content._tag === "HarnessRequest" && item.content.request._tag !== "Permission"
        ? [item.content.request.toolCall]
        : [],
    ),
  );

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

const isTask = (item: SessionItem): boolean => item.content._tag === "BackgroundTask";

const withTasksInThePlaceOfTheirToolCalls = (
  items: ReadonlyArray<SessionItem>,
): ReadonlyArray<SessionItem> => {
  const ids = new Set<string>(items.map((item) => item.id));
  const byCall = new Map(
    items.flatMap((item) =>
      item.content._tag === "BackgroundTask" &&
      item.content.toolCall !== null &&
      ids.has(item.content.toolCall)
        ? [[item.content.toolCall, item] as const]
        : [],
    ),
  );
  const placed = new Set<SessionItem>(byCall.values());
  return items.flatMap((item) => (placed.has(item) ? [] : [byCall.get(item.id) ?? item]));
};

const isTodoList = (item: SessionItem | undefined): boolean => item?.content._tag === "TodoList";

const firstOfEachRunOfTodoListsByLast = (
  items: ReadonlyArray<SessionItem>,
): ReadonlyMap<string, string> => {
  const firstByLast = new Map<string, string>();
  items.forEach((item, place) => {
    if (isTodoList(item) && !isTodoList(items[place + 1])) {
      let first = place;
      while (isTodoList(items[first - 1])) {
        first -= 1;
      }
      firstByLast.set(item.id, items[first]?.id ?? item.id);
    }
  });
  return firstByLast;
};

const shownTurn = (
  id: TurnId,
  turn: Turn | undefined,
  items: ReadonlyArray<SessionItem>,
  all: ReadonlyArray<SessionItem>,
): ShownTurn => {
  const ended = turn !== undefined && turn.end !== null;
  const asking = askingToolCalls(items);
  const permissions = permissionsOf(items);
  const onTheirCalls = new Set<SessionItem>(permissions.values());
  const steps = withTasksInThePlaceOfTheirToolCalls(
    items.filter((item) => !asking.has(item.id) && !onTheirCalls.has(item)),
  );
  const runs = firstOfEachRunOfTodoListsByLast(steps);
  const shown = steps.filter((item) => !isTodoList(item) || runs.has(item.id));
  const answer = ended ? answerOf(shown) : [];
  const stays = ended
    ? shown.filter(
        (item) => item.content._tag === "UserMessage" || isDecision(item) || isTask(item),
      )
    : [];
  const work = shown.filter((item) => !answer.includes(item) && !stays.includes(item));
  const kept = stays.map((item) => ({ item, subagentTask: subagentTaskIn(items, item) }));
  const opener = turn?.harnessStarted?.task ?? null;
  return {
    _tag: "Turn",
    id,
    turn,
    work: workRowsOf(null, groupedBySubagent(work), permissions, runs),
    kept,
    answer,
    openedBy: opener === null ? null : (all.find((item) => item.id === opener) ?? null),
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

const subagentTaskIn = (items: ReadonlyArray<SessionItem>, item: SessionItem): string | null => {
  const started = items.find((other) => other.id === item.subagent?.id);
  return started?.content._tag === "ToolCall" ? started.content.asked : null;
};

/** The Session's todo list: its newest todo list of the main agent, or none while it has none. */
export const todoListOf = (record: HeldRecord | undefined): ReadonlyArray<Todo> => {
  const newest = (record?.items ?? []).findLast(
    (item) => item.content._tag === "TodoList" && item.subagent === null,
  );
  return newest?.content._tag === "TodoList" ? newest.content.todos : [];
};

/** A Background Task that is open, with its Session Item. */
export interface OpenTask {
  readonly item: SessionItem;
  readonly task: BackgroundTask;
}

/** The Session's open Background Tasks, in the order they started. */
export const openTasksOf = (record: HeldRecord | undefined): ReadonlyArray<OpenTask> =>
  (record?.items ?? []).flatMap((item) =>
    item.content._tag === "BackgroundTask" && item.closing === null
      ? [{ item, task: item.content }]
      : [],
  );

/** What the subagent that made a Session Item was asked to do, or null for the main agent. */
export const subagentTask = (record: HeldRecord | undefined, item: SessionItem): string | null =>
  subagentTaskIn(record?.items ?? [], item);

type InOrder = ShownMessage | { readonly _tag: "Turn"; readonly id: TurnId };

const withItemlessTurnsAfterTheTurnBefore = (
  entries: Array<InOrder>,
  turns: ReadonlyArray<Turn>,
): Array<InOrder> => {
  for (const [place, turn] of turns.entries()) {
    if (!entries.some((entry) => entry._tag === "Turn" && entry.id === turn.id)) {
      const before = turns[place - 1]?.id;
      const at = entries.findIndex((entry) => entry._tag === "Turn" && entry.id === before);
      entries.splice(at + 1, 0, { _tag: "Turn", id: turn.id });
    }
  }
  return entries;
};

/**
 * What the session view shows of a Session, in the order it happened, the messages still on
 * their way last: the user's messages, and each Turn with its work and its answer, a message
 * sent into a running Turn among its work, where it was sent, and a Turn the Harness started
 * by itself after the Turn before it. A Session Item of a kind this Client does not know is
 * left out.
 */
export const shownSession = (
  record: HeldRecord | undefined,
  pending: ReadonlyArray<PendingMessage>,
): ReadonlyArray<ShownEntry> => {
  const saved = (record?.items ?? []).filter(isKnown);
  const turns = new Map((record?.turns ?? []).map((turn) => [turn.id, turn]));
  const messagesAndTurnsInOrder: Array<InOrder> = [];
  const turnItems = new Map<TurnId, Array<SessionItem>>();
  const startTurn = (id: TurnId) => {
    if (!turnItems.has(id)) {
      turnItems.set(id, []);
      messagesAndTurnsInOrder.push({ _tag: "Turn", id });
    }
  };
  for (const item of saved) {
    const sentInto =
      item.content._tag === "UserMessage" &&
      item.turnId !== null &&
      (turnItems.has(item.turnId) || (turns.get(item.turnId)?.harnessStarted ?? null) !== null);
    if (item.content._tag === "UserMessage" && !sentInto) {
      messagesAndTurnsInOrder.push({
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
  const inOrder = withItemlessTurnsAfterTheTurnBefore(messagesAndTurnsInOrder, record?.turns ?? []);
  return [
    ...inOrder.map((entry) =>
      entry._tag === "Turn"
        ? shownTurn(entry.id, turns.get(entry.id), turnItems.get(entry.id) ?? [], saved)
        : entry,
    ),
    ...pending.flatMap((message): ReadonlyArray<ShownEntry> =>
      savedIds.has(message.id)
        ? []
        : [{ _tag: "Message", id: message.id, text: message.text, sending: true, closing: null }],
    ),
  ];
};
