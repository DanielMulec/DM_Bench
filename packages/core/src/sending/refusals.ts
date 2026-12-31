import { Effect } from "effect";

import type { ItemIdTaken } from "../session-records/changes.ts";
import {
  AnswerRefused,
  heldBackCommandOf,
  RenameRefused,
  SendRefused,
  SettingsRefused,
} from "../shapes.ts";
import type {
  AnswerRefusal,
  RefusedFor,
  RenameRefusal,
  SendRefusal,
  SessionItemId,
  SettingsRefusal,
  SlashCommand,
} from "../shapes.ts";

export const refuse = (reason: SendRefusal, message: string, refusedFor?: RefusedFor) =>
  Effect.fail(
    new SendRefused({ reason, message, ...(refusedFor === undefined ? null : { refusedFor }) }),
  );

export const refuseSessionGone = refuse("sessionNotFound", "The Host has no such Session.");

export const refuseAnswer = (reason: AnswerRefusal, message: string) =>
  Effect.fail(new AnswerRefused({ reason, message }));

class AnswerRefusedForNow extends AnswerRefused {
  readonly passesAtAStart = true;
}

export const passesAtAStart = (refusal: AnswerRefused): boolean => "passesAtAStart" in refusal;

/**
 * Refuses an answer as no Turn waits, for a cause that the Host's next start can lift: the Host stops, or
 * has no Harness. A Client is told an `AnswerRefused` like any other.
 */
export const refuseAnswerForNow = (message: string) =>
  Effect.fail(new AnswerRefusedForNow({ reason: "noTurnWaiting", message }));

export const refuseSettings = (reason: SettingsRefusal, message: string) =>
  Effect.fail(new SettingsRefused({ reason, message }));

export const refuseRename = (reason: RenameRefusal, message: string) =>
  Effect.fail(new RenameRefused({ reason, message }));

export const refuseTaken = (taken: ItemIdTaken) =>
  refuse("itemIdTaken", `The Session already holds a Session Item with the id ${taken.id}.`);

export const refuseToEndTasks = (
  itemIds: readonly [SessionItemId, ...ReadonlyArray<SessionItemId>],
) =>
  refuse(
    "backgroundTasksRunning",
    "A Background Task of the Session is open, and the stream it runs on cannot take a Turn set as the message needs it; its end would end the task.",
    { _tag: "BackgroundTasks", itemIds },
  );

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
