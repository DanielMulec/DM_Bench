import type { HeldRecord } from "@dm-bench/core/client";
import { startsWithSlashCommand } from "@dm-bench/core/shapes";
import type {
  EnterWhileTurnRuns,
  HarnessDescription,
  QueuedMessage,
  Turn,
  TurnId,
} from "@dm-bench/core/shapes";

import { openTasksOf, openTurnOf, turnRunning, unsavedOf } from "./shown-session.ts";
import type { PendingMessage } from "./shown-session.ts";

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
      ...unsavedOf(record, pending).flatMap(({ id, images, queued, text, unanswered }) =>
        queued
          ? [
              {
                id,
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
  /** What Enter does, and so Send. */
  readonly enter: EnterWhileTurnRuns;
  /** Whether ⌘Enter does the other: where the message can only wait, both queue it. */
  readonly offersBoth: boolean;
}

/**
 * What becomes of the message being written while a Turn runs, or null while none does. As the
 * Host does, it takes a message for one that waits which begins with a Slash Command, which the
 * Harness takes none of meanwhile, or whose Turn the user stopped.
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
  /** DM Bench's own setting for Enter. */
  readonly setting: EnterWhileTurnRuns;
  /** The Turn this page last asked the Host to stop. */
  readonly stopAsked: TurnId | null;
}): WhileTurnRuns | null => {
  if (!turnRunning(record, pending)) {
    return null;
  }
  const openTurn: Turn | undefined = openTurnOf(record);
  const canOnlyWait =
    startsWithSlashCommand(draft) ||
    harness?.capabilities.includes("messageWhileTurnRuns") !== true ||
    (openTurn !== undefined && openTurn.id === stopAsked);
  return canOnlyWait ? { enter: "queue", offersBoth: false } : { enter: setting, offersBoth: true };
};
