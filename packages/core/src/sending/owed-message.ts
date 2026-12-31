import { Deferred, Effect } from "effect";

import type { TurnMessage, TurnStart } from "../harness-contract.ts";

/**
 * A message whose hand-over the Host owes, a saved one of the user's or DM Bench's own. Its stream hands
 * it over once the list of owed work lets it `go`, and the list goes on once it has `left`: the Harness
 * Adapter has it, or the Host gave it up.
 */
export interface OwedMessage {
  readonly message: TurnMessage;
  /** `Message.answered` of the request that saved it; for DM Bench's own, that its try begins. */
  readonly answered: Deferred.Deferred<void>;
  readonly go: Deferred.Deferred<void>;
  readonly left: Deferred.Deferred<void>;
}

/** What a new stream starts a Turn with, beside the Harness Conversation it resumes. */
export type HandedStart = Omit<TurnStart, "resume">;

/**
 * How a try to have the Harness go on with a cut Turn came out: over, as once the Harness has the
 * message, or that no Harness read it, and nothing says that the next try meets the same.
 */
export type TryOutcome = "over" | "neverRead";

/** Whose message a Turn started with: the user's, or DM Bench's own, with how the try under way comes out. */
type FirstMessageOrigin =
  | { readonly _tag: "User" }
  | { readonly _tag: "Continuation"; readonly outcome: Deferred.Deferred<TryOutcome> };

/** The message a Turn started with. */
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

/** The same message, to be handed over anew, to another stream. */
export const owedAnew = ({ answered, message }: OwedMessage): OwedMessage =>
  owedMessage(message, answered);

/** Has the list of owed work go on past messages the Harness Adapter has, or is not to get. */
export const leaveTheList = (owed: ReadonlyArray<OwedMessage>): void => {
  for (const { left } of owed) {
    Deferred.doneUnsafe(left, Effect.void);
  }
};
