import type { HeldRecord } from "@dm-bench/core/client";
import type {
  BackgroundTask,
  SessionItem,
  SessionItemId,
  StoredImage,
  Todo,
  Turn,
  TurnId,
} from "@dm-bench/core/shapes";
import { DateTime } from "effect";

/** A message the user sent, shown at once under the id the Client made for it. */
export interface PendingMessage {
  readonly id: SessionItemId;
  readonly text: string;
  readonly images: ReadonlyArray<StoredImage>;
  readonly goesTo: Destination;
  /** Set once the Client's wait for the Host's answer is over: the message is no longer on its way. */
  readonly unanswered?: Unanswered;
}

interface Unanswered {
  /**
   * The entry it is shown after, or null for the first place, so that what is saved later follows
   * it; absent when the Session Record was not held as the wait ended.
   */
  readonly after?: string | null;
}

/** Where a sent message goes, as far as this Client can tell before the Host has it. */
export type Destination = "conversation" | "queue";

/** The messages the Host has not shown to have: as a Session Item, or queued. */
export const unsavedOf = (
  record: HeldRecord | undefined,
  pending: ReadonlyArray<PendingMessage>,
): ReadonlyArray<PendingMessage> => {
  const saved = new Set<string | null>([
    ...(record?.queue.messages ?? []).map(({ id }) => id),
    ...(record?.items ?? []).flatMap(({ content, id }) =>
      content._tag === "UserMessage" ? [id, content.queuedAs] : [id],
    ),
  ]);
  return pending.filter(({ id }) => !saved.has(id));
};

/**
 * Whether a Turn runs in the Session as the session view holds it, or a message on its way may be
 * starting one: one on its way to the queue starts none.
 */
export const turnRunning = (
  record: HeldRecord | undefined,
  pending: ReadonlyArray<PendingMessage>,
): boolean =>
  openTurnOf(record) !== undefined ||
  unsavedOf(record, pending).some(
    ({ goesTo, unanswered }) => goesTo === "conversation" && unanswered === undefined,
  );

export const openTurnOf = (record: HeldRecord | undefined): Turn | undefined =>
  (record?.turns ?? []).findLast((turn) => turn.end === null);

/**
 * One row of a Turn's work. A subagent's rows leave out its report, which the task's end line
 * shows; a permission is no row of its own: its tool call's row shows how it stands.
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
 * A Turn as the session view shows it. While it runs, its work holds the messages sent into it too; once
 * it has ended, its work folds behind one line, without a question still open. The tool call with which
 * the Harness asked a question or presented a plan is not shown: its request is.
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
  /** Once the Turn has ended, what stays in sight when its work folds, in the order it happened. */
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
 * into it, a question or a plan the user answered, with who asked, an answer the Harness did not
 * confirm, a Background Task the Turn started, or a compaction of the conversation.
 */
export interface KeptItem {
  readonly item: SessionItem;
  /** What the subagent that asked was asked to do, or null when the main agent or the user did. */
  readonly subagentTask: string | null;
  /** For a Background Task that is a subagent's, that subagent's rows; none otherwise. */
  readonly rows: ReadonlyArray<WorkRow>;
}

/** A message of the user: saved, on its way, or unanswered, under the id its Client made. */
interface ShownMessage {
  readonly _tag: "Message";
  readonly id: SessionItemId;
  readonly text: string;
  readonly images: ReadonlyArray<StoredImage>;
  /** `notSent`: it was queued, and its Turn failed before it reached the Harness. */
  readonly state: "sending" | "saved" | "notSent";
}

/** That DM Bench asked the Harness to go on with a cut Turn, shown where the Turn that does begins. */
interface ShownContinuation {
  readonly _tag: "Continuation";
  readonly id: SessionItemId;
}

export type ShownEntry = ShownMessage | ShownTurn | ShownContinuation;

export const turnEnded = (turn: ShownTurn): boolean => (turn.turn?.end ?? null) !== null;

/** How long a Turn that has ended worked, in milliseconds. */
export const workedFor = (turn: Turn): number =>
  turn.end === null
    ? 0
    : DateTime.toEpochMillis(turn.end.at) - DateTime.toEpochMillis(turn.startedAt);

const isShown = ({ content }: SessionItem): boolean =>
  content._tag !== "OtherKind" && !(content._tag === "UserMessage" && content.backInQueue);

const subagentStartedBy = (item: SessionItem): string =>
  item.content._tag === "BackgroundTask" && item.content.toolCall !== null
    ? item.content.toolCall
    : item.id;

interface Grouping {
  readonly bySubagent: ReadonlyMap<string | null, ReadonlyArray<SessionItem>>;
  readonly permissions: ReadonlyMap<string, SessionItem>;
  readonly keys: ReadonlyMap<string, string>;
}

const isReportOnTheEndLine = (row: SessionItem, task: SessionItem): boolean =>
  task.content._tag === "BackgroundTask" &&
  task.content.endLine !== null &&
  row.content._tag === "AnswerText" &&
  row.content.text.trim() === task.content.endLine.trim();

const subagentRowsOf = (item: SessionItem, grouping: Grouping): ReadonlyArray<WorkRow> => {
  const started = subagentStartedBy(item);
  if (!grouping.bySubagent.has(started)) {
    return [];
  }
  const rows = workRowsOf(started, grouping);
  const last = rows.at(-1);
  return last !== undefined && isReportOnTheEndLine(last.item, item) ? rows.slice(0, -1) : rows;
};

const workRowsOf = (subagent: string | null, grouping: Grouping): ReadonlyArray<WorkRow> =>
  (grouping.bySubagent.get(subagent) ?? []).map((item) => ({
    key: grouping.keys.get(item.id) ?? item.id,
    item,
    subagent: subagentRowsOf(item, grouping),
    permission: grouping.permissions.get(item.id) ?? null,
  }));

const groupedBySubagent = (work: ReadonlyArray<SessionItem>, tasks: ReadonlyArray<SessionItem>) => {
  const ids = new Set<string>([...work, ...tasks].map(subagentStartedBy));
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
    if (isTask(item) || item.content._tag === "AnswerUnconfirmed") {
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

export const isAllowedForSession = (item: SessionItem | null): boolean =>
  item?.content._tag === "HarnessRequest" &&
  item.content.request._tag === "Permission" &&
  item.content.request.answer?._tag === "AllowForSession";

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

const isWaiting = ({ closing, content }: SessionItem): boolean =>
  content._tag === "HarnessRequest" && closing === null;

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
        (item) =>
          item.content._tag === "UserMessage" ||
          item.content._tag === "Compaction" ||
          item.content._tag === "AnswerUnconfirmed" ||
          isDecision(item) ||
          isTask(item),
      )
    : [];
  const work = shown.filter(
    (item) => !answer.includes(item) && !stays.includes(item) && !(ended && isWaiting(item)),
  );
  const grouping = {
    bySubagent: groupedBySubagent(work, stays.filter(isTask)),
    permissions,
    keys: runs,
  };
  const kept = stays.map((item) => ({
    item,
    subagentTask: subagentTaskIn(items, item),
    rows: isTask(item) ? subagentRowsOf(item, grouping) : [],
  }));
  const opener = turn?.harnessStarted?.task ?? null;
  return {
    _tag: "Turn",
    id,
    turn,
    work: workRowsOf(null, grouping),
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
  (record?.items ?? []).filter(isWaiting);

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

/**
 * The open Background Task whose subagent made the Session Item, as a Harness Request its
 * subagent opened, also through a subagent of its own; undefined for one of the main agent.
 */
export const openTaskOf = (
  record: HeldRecord | undefined,
  item: SessionItem,
): OpenTask | undefined => {
  const items = record?.items ?? [];
  const passed = new Set<string>();
  for (let subagent = item.subagent; subagent !== null && !passed.has(subagent.id);) {
    passed.add(subagent.id);
    const started = subagent.id;
    const task = openTasksOf(record).find(({ task }) => task.toolCall === started);
    if (task !== undefined) {
      return task;
    }
    subagent = items.find((other) => other.id === started)?.subagent ?? null;
  }
  return undefined;
};

/** What the subagent that made a Session Item was asked to do, or null for the main agent. */
export const subagentTask = (record: HeldRecord | undefined, item: SessionItem): string | null =>
  subagentTaskIn(record?.items ?? [], item);

type InOrder = ShownMessage | ShownContinuation | { readonly _tag: "Turn"; readonly id: TurnId };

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

const shownUnsaved = (message: PendingMessage): ShownMessage => ({
  _tag: "Message",
  id: message.id,
  text: message.text,
  images: message.images,
  state: message.unanswered === undefined ? "sending" : "saved",
});

const amongTheSaved = (
  saved: ReadonlyArray<ShownEntry>,
  notSaved: ReadonlyArray<PendingMessage>,
): ReadonlyArray<ShownEntry> => {
  const places = new Set<string | null | undefined>([null, ...saved.map(({ id }) => id)]);
  const placed = Map.groupBy(notSaved, ({ unanswered }) =>
    places.has(unanswered?.after) ? unanswered?.after : undefined,
  );
  const after = (place: string | null | undefined) => (placed.get(place) ?? []).map(shownUnsaved);
  return [
    ...after(null),
    ...saved.flatMap((entry) => [entry, ...after(entry.id)]),
    ...after(undefined),
  ];
};

const openerOf = ({ content, id }: SessionItem): ShownMessage | ShownContinuation | undefined => {
  switch (content._tag) {
    case "UserMessage":
      return {
        _tag: "Message",
        id,
        text: content.text,
        images: content.images,
        state: content.notSent ? "notSent" : "saved",
      };
    case "ContinuationMessage":
      return { _tag: "Continuation", id };
    default:
      return undefined;
  }
};

/**
 * What the session view shows of a Session, in the order it happened, the messages still on their
 * way last. A Turn the Harness started by itself follows the Turn before it; a Session Item of a
 * kind this Client does not know is left out, and so is a message that is queued.
 */
export const shownSession = (
  record: HeldRecord | undefined,
  pending: ReadonlyArray<PendingMessage>,
): ReadonlyArray<ShownEntry> => {
  const saved = (record?.items ?? []).filter(isShown);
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
    const opener = sentInto ? undefined : openerOf(item);
    if (opener !== undefined) {
      messagesAndTurnsInOrder.push(opener);
    }
    if (item.turnId !== null) {
      startTurn(item.turnId);
      if (opener === undefined) {
        turnItems.get(item.turnId)?.push(item);
      }
    }
  }
  const inOrder = withItemlessTurnsAfterTheTurnBefore(messagesAndTurnsInOrder, record?.turns ?? []);
  return amongTheSaved(
    inOrder.map((entry) =>
      entry._tag === "Turn"
        ? shownTurn(entry.id, turns.get(entry.id), turnItems.get(entry.id) ?? [], saved)
        : entry,
    ),
    unsavedOf(record, pending).filter(({ goesTo }) => goesTo === "conversation"),
  );
};

/** The message as unanswered from now on, in the place it is shown in now. */
export const unansweredFromNow = (
  record: HeldRecord | undefined,
  message: PendingMessage,
): PendingMessage =>
  message.unanswered === undefined
    ? {
        ...message,
        unanswered:
          record === undefined ? {} : { after: shownSession(record, []).at(-1)?.id ?? null },
      }
    : message;
