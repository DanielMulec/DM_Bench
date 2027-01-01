import { Deferred, Effect } from "effect";

import type { TurnMessage, TurnStart } from "../harness-contract.ts";

export interface OwedMessage {
  readonly message: TurnMessage;
  /** `Message.answered` of the request that saved it; for DM Bench's own, that its try begins. */
  readonly answered: Deferred.Deferred<void>;
  readonly go: Deferred.Deferred<void>;
  readonly left: Deferred.Deferred<void>;
}

export type HandedStart = Omit<TurnStart, "resume">;

export type TryOutcome = "over" | "neverRead";

type FirstMessageOrigin =
  | { readonly _tag: "User" }
  | { readonly _tag: "Continuation"; readonly outcome: Deferred.Deferred<TryOutcome> };

export interface FirstMessage {
  readonly owed: OwedMessage;
  readonly start: HandedStart;
  readonly origin: FirstMessageOrigin;
  /**
   * Whether another stream may take the Turn where the Harness never read the message: one does once
   * for the user's, and after each try but the last for DM Bench's own.
   */
  readonly mayPrepareAnotherStream: boolean;
}

export const owedMessage = (
  message: TurnMessage,
  answered: Deferred.Deferred<void>,
): OwedMessage => ({
  message,
  answered,
  go: Deferred.makeUnsafe(),
  left: Deferred.makeUnsafe(),
});

export const owedAnew = ({ answered, message }: OwedMessage): OwedMessage =>
  owedMessage(message, answered);

export const leaveTheList = (owed: ReadonlyArray<OwedMessage>): void => {
  for (const { left } of owed) {
    Deferred.doneUnsafe(left, Effect.void);
  }
};
