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
  SettingsRefusal,
  SlashCommand,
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
