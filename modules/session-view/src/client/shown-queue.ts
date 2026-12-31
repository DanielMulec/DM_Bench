import type { HeldRecord } from "@dm-bench/core/client";
import { QueuedMessageId, startsWithSlashCommand } from "@dm-bench/core/shapes";
import type { EnterWhileTurnRuns, HarnessDescription, QueuedMessage } from "@dm-bench/core/shapes";

import { openTasksOf, openTurnOf, turnRunning, unsavedOf } from "./shown-session.ts";
import type { Destination, PendingMessage } from "./shown-session.ts";

export interface ShownQueued extends Pick<QueuedMessage, "id" | "images" | "text"> {
  /** Whether the Host has not said yet that it saved the message. */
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
                saving: unanswered === undefined,
                waitsForBackgroundTasks: false,
              },
            ]
          : [],
      ),
    ],
  };
};

/** What becomes of a message sent while a Turn runs. */
export interface WhileTurnRuns {
  /** What Enter does, and so Send; null while the Host has not told the setting that decides it. */
  readonly enter: EnterWhileTurnRuns | null;
  /** Whether ⌘Enter does the other: where the message can only wait, both queue it. */
  readonly offersBoth: boolean;
}

/** What becomes of the message being written while a Turn runs, or null while none does. */
export const whileTurnRunsOf = ({
  draft,
  harness,
  pending,
  record,
  setting,
}: {
  readonly record: HeldRecord | undefined;
  readonly pending: ReadonlyArray<PendingMessage>;
  readonly draft: string;
  readonly harness: HarnessDescription | null;
  /** DM Bench's own setting for Enter, or null while the Host has not told it. */
  readonly setting: EnterWhileTurnRuns | null;
}): WhileTurnRuns | null => {
  if (!turnRunning(record, pending)) {
    return null;
  }
  const canOnlyWait =
    startsWithSlashCommand(draft) ||
    harness?.capabilities.includes("messageWhileTurnRuns") !== true ||
    openTurnOf(record)?.stopping === true;
  return canOnlyWait ? { enter: "queue", offersBoth: false } : { enter: setting, offersBoth: true };
};

/** A key that sends the message; the Send control does as Enter does. */
export type SendKey = "Enter" | "CommandEnter";

/** How a message is sent. */
export interface Sending {
  /** What the user chose for it where a Turn runs. */
  readonly chosen: EnterWhileTurnRuns;
  readonly goesTo: Destination;
}

const theOther = { send: "queue", queue: "send" } as const satisfies Record<
  EnterWhileTurnRuns,
  EnterWhileTurnRuns
>;

const oneIsFreeToGo = (record: HeldRecord | undefined): boolean =>
  record !== undefined && !record.queue.held && record.queue.messages.length > 0;

/**
 * How the key sends the message, or null where a Turn runs, or may run, and the Host has not told
 * which of the two the key does.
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
  if (whileTurnRuns === null) {
    return record === undefined && setting === null
      ? null
      : { chosen: setting ?? "send", goesTo: oneIsFreeToGo(record) ? "queue" : "conversation" };
  }
  const { enter, offersBoth } = whileTurnRuns;
  if (enter === null) {
    return null;
  }
  const chosen = offersBoth && key === "CommandEnter" ? theOther[enter] : enter;
  return { chosen, goesTo: chosen === "queue" ? "queue" : "conversation" };
};
