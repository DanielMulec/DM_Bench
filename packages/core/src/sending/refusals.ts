import { Effect } from "effect";

import type { HarnessAdapter } from "../harness-contract.ts";
import type { ItemIdTaken } from "../session-records/changes.ts";
import {
  AnswerRefused,
  heldBackCommandOf,
  RenameRefused,
  SendRefused,
  SettingsRefused,
  startsWithSlashCommand,
} from "../shapes.ts";
import type {
  AnswerRefusal,
  RefusedFor,
  RenameRefusal,
  SendRefusal,
  SessionItemId,
  SettingsRefusal,
  SlashCommand,
  TurnId,
} from "../shapes.ts";

export const refuse = (reason: SendRefusal, message: string, refusedFor?: RefusedFor) =>
  Effect.fail(
    new SendRefused({ reason, message, ...(refusedFor === undefined ? null : { refusedFor }) }),
  );

export const refuseAnswer = (reason: AnswerRefusal, message: string) =>
  Effect.fail(new AnswerRefused({ reason, message }));

export const refuseSettings = (reason: SettingsRefusal, message: string) =>
  Effect.fail(new SettingsRefused({ reason, message }));

export const refuseRename = (reason: RenameRefusal, message: string) =>
  Effect.fail(new RenameRefused({ reason, message }));

export const refuseTaken = (taken: ItemIdTaken) =>
  refuse("itemIdTaken", `The Session already holds a Session Item with the id ${taken.id}.`);

export const refuseRequestOpen = (itemId: SessionItemId) =>
  refuse(
    "requestOpen",
    "A Harness Request waits for its answer in the Session; a message can be sent once it is answered.",
    { _tag: "Request", itemId },
  );

/**
 * Refuses a message while the Turn `turnId` runs, unless the Harness Adapter declares that its
 * Harness takes one, and a message that starts with a Slash Command, which is not dropped
 * into running work.
 */
export const refuseWhileRunning = (adapter: HarnessAdapter, text: string, turnId: TurnId) => {
  if (!adapter.capabilities.includes("messageWhileTurnRuns")) {
    return refuse(
      "turnRunning",
      "A Turn is running in the Session; a message can be sent when it has ended.",
      { _tag: "Turn", turnId },
    );
  }
  return startsWithSlashCommand(text)
    ? refuse(
        "slashCommandWhileTurnRuns",
        "A Turn is running in the Session; a message that starts with a Slash Command can be sent when it has ended.",
        { _tag: "Turn", turnId },
      )
    : Effect.void;
};

/**
 * Refuses a message that starts with a command DM Bench holds back, with the Slash Commands the
 * Harness `declared` in the Session's folder.
 */
export const refuseHeldBack = (text: string, declared: ReadonlyArray<SlashCommand>) => {
  const heldBack = heldBackCommandOf(text, declared);
  return heldBack === null
    ? Effect.void
    : refuse(
        "commandHeldBack",
        `/${heldBack} is not available in DM Bench yet; a new Session gives a fresh conversation.`,
      );
};
