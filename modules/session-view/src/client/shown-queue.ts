import type { HeldRecord } from "@dm-bench/core/client";
import { QueuedMessageId, startsWithSlashCommand } from "@dm-bench/core/shapes";
import type {
  EnterWhileTurnRuns,
  HarnessDescription,
  QueuedMessage,
  Turn,
  TurnId,
} from "@dm-bench/core/shapes";

import {
  openTasksOf,
  openTurnOf,
  turnRunning,
  unsavedOf,
  waitingRequests,
} from "./shown-session.ts";
import type { Destination, PendingMessage } from "./shown-session.ts";

export interface ShownQueued extends Pick<QueuedMessage, "id" | "images" | "text"> {
  /** Whether the Host is known to hold it, without which nothing can be done with it. */
  readonly saved: boolean;
  /** Whether it is on its way to the Host, whose answer is still waited for. */
  readonly saving: boolean;
  /** Whether it holds the queue for the sake of the open Background Tasks, as its row then says. */
  readonly waitsForBackgroundTasks: boolean;
}

export interface ShownQueue {
  readonly held: boolean;
  readonly messages: ReadonlyArray<ShownQueued>;
}

/** The Session's Queued Messages, those still on their way to the Host last. */
export const shownQueue = (
  record: HeldRecord | undefined,
  pending: ReadonlyArray<PendingMessage>,
): ShownQueue => {
  const tasksOpen = openTasksOf(record).length > 0;
  return {
    held: record?.queue.held ?? false,
    messages: [
      ...(record?.queue.messages ?? []).map((message) => ({
        id: message.id,
        text: message.text,
        images: message.images,
        saved: true,
        saving: false,
        waitsForBackgroundTasks: message.waitsForBackgroundTasks && tasksOpen,
      })),
      ...unsavedOf(record, pending).flatMap(({ goesTo, id, images, text, unanswered }) =>
        goesTo === "queue"
          ? [
              {
                id: QueuedMessageId.make(id),
                text,
                images,
                saved: false,
                saving: unanswered === undefined,
                waitsForBackgroundTasks: false,
              },
            ]
          : [],
      ),
    ],
  };
};

const requestOpen = (record: HeldRecord | undefined): boolean => waitingRequests(record).length > 0;

const startsItsOwnTurn = (text: string, harness: HarnessDescription | null): boolean =>
  startsWithSlashCommand(text) || harness?.capabilities.includes("messageWhileTurnRuns") !== true;

const isBeingStopped = ({ id, stopping }: Turn, stopAsked: TurnId | null): boolean =>
  stopping || id === stopAsked;

/** What becomes of a message sent while a Turn runs. */
export interface WhileTurnRuns {
  /** What Enter does, and so Send; null while the Host has not told the setting that decides it. */
  readonly enter: EnterWhileTurnRuns | null;
  /** Whether ⌘Enter does the other: where the message can only wait, both queue it. */
  readonly offersBoth: boolean;
}

/**
 * What becomes of the message being written while a Turn runs, or null while none does. A message on
 * its way into the conversation may be starting one, and counts as one.
 */
export const whileTurnRunsOf = ({
  draft,
  harness,
  pending,
  record,
  setting,
  stopAsked,
}: {
  readonly record: HeldRecord | undefined;
  readonly pending: ReadonlyArray<PendingMessage>;
  readonly draft: string;
  readonly harness: HarnessDescription | null;
  /** DM Bench's own setting for Enter, or null while the Host has not told it. */
  readonly setting: EnterWhileTurnRuns | null;
  /** The Turn this Client asked the Host to stop last, or null for none and for a failed ask. */
  readonly stopAsked: TurnId | null;
}): WhileTurnRuns | null => {
  if (!turnRunning(record, pending)) {
    return null;
  }
  const openTurn = openTurnOf(record);
  const canOnlyWait =
    requestOpen(record) ||
    startsItsOwnTurn(draft, harness) ||
    (openTurn !== undefined && isBeingStopped(openTurn, stopAsked));
  return canOnlyWait ? { enter: "queue", offersBoth: false } : { enter: setting, offersBoth: true };
};

/** What "Send now" does with a Queued Message as things stand, or that the Host refuses it now. */
export type SendNowDoes =
  | "startsATurn"
  | "goesIntoTheTurn"
  | "goesToTheFront"
  | "goesToThePausedFront"
  | "waitsForTheStop";

export const sendNowDoesOf = (
  { text }: Pick<ShownQueued, "text">,
  {
    harness,
    record,
    stopAsked,
  }: {
    readonly record: HeldRecord | undefined;
    readonly harness: HarnessDescription | null;
    readonly stopAsked: TurnId | null;
  },
): SendNowDoes => {
  const openTurn = openTurnOf(record);
  if (openTurn === undefined) {
    return "startsATurn";
  }
  const stops = isBeingStopped(openTurn, stopAsked);
  if (startsItsOwnTurn(text, harness)) {
    return stops || record?.queue.held === true ? "goesToThePausedFront" : "goesToTheFront";
  }
  return stops ? "waitsForTheStop" : "goesIntoTheTurn";
};

/** A key that sends the message; the Send control does as Enter does. */
export type SendKey = "Enter" | "CommandEnter";

/** How a message is sent. */
export interface Sending {
  /** What the user chose for it where a Turn runs, by the key and the setting alone. */
  readonly chosen: EnterWhileTurnRuns;
  /** Where it is shown until the Host has it, which queues some whatever was chosen. */
  readonly goesTo: Destination;
}

const theOther = { send: "queue", queue: "send" } as const satisfies Record<
  EnterWhileTurnRuns,
  EnterWhileTurnRuns
>;

const waitsWithNoTurn = (record: HeldRecord | undefined): boolean =>
  requestOpen(record) ||
  (record !== undefined && !record.queue.held && record.queue.messages.length > 0);

/**
 * How the key sends the message, or null where a Turn that would take it runs, or may run, and the Host
 * has not told which of the two the key chooses.
 */
export const sendingBy = (
  key: SendKey,
  {
    record,
    setting,
    whileTurnRuns,
  }: {
    readonly record: HeldRecord | undefined;
    readonly setting: EnterWhileTurnRuns | null;
    readonly whileTurnRuns: WhileTurnRuns | null;
  },
): Sending | null => {
  if (setting === null) {
    if (whileTurnRuns?.offersBoth === false) {
      return { chosen: "queue", goesTo: "queue" };
    }
    return record === undefined || whileTurnRuns !== null
      ? null
      : { chosen: "send", goesTo: waitsWithNoTurn(record) ? "queue" : "conversation" };
  }
  const chosen = key === "CommandEnter" ? theOther[setting] : setting;
  const waits =
    whileTurnRuns === null
      ? waitsWithNoTurn(record)
      : !whileTurnRuns.offersBoth || chosen === "queue";
  return { chosen, goesTo: waits ? "queue" : "conversation" };
};
