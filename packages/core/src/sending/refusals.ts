import { Effect } from "effect";

import type { HarnessAdapter } from "../harness-contract.ts";
import type { ItemIdTaken } from "../session-records/changes.ts";
import { AnswerRefused, SendRefused, SettingsRefused, startsWithSlashCommand } from "../shapes.ts";
import type { AnswerRefusal, SendRefusal, SettingsRefusal } from "../shapes.ts";

export const refuse = (reason: SendRefusal, message: string) =>
  Effect.fail(new SendRefused({ reason, message }));

export const refuseAnswer = (reason: AnswerRefusal, message: string) =>
  Effect.fail(new AnswerRefused({ reason, message }));

export const refuseSettings = (reason: SettingsRefusal, message: string) =>
  Effect.fail(new SettingsRefused({ reason, message }));

export const refuseTaken = (taken: ItemIdTaken) =>
  refuse("itemIdTaken", `The Session already holds a Session Item with the id ${taken.id}.`);

export const refuseRequestOpen = refuse(
  "requestOpen",
  "A Harness Request waits for its answer in the Session; a message can be sent once it is answered.",
);

/**
 * Refuses a message while a Turn runs, unless the Harness Adapter declares that its Harness
 * takes one, and a message that starts with a Slash Command, which is not dropped
 * into running work.
 */
export const refuseWhileRunning = (adapter: HarnessAdapter, text: string) => {
  if (!adapter.capabilities.includes("messageWhileTurnRuns")) {
    return refuse(
      "turnRunning",
      "A Turn is running in the Session; a message can be sent when it has ended.",
    );
  }
  return startsWithSlashCommand(text)
    ? refuse(
        "slashCommandWhileTurnRuns",
        "A Turn is running in the Session; a message that starts with a Slash Command can be sent when it has ended.",
      )
    : Effect.void;
};
