import { Deferred, Effect } from "effect";

import type { TurnMessage, TurnStart } from "../harness-contract.ts";

/**
 * A message whose hand-over the Host owes, a saved one of the user's or DM Bench's own. Its stream hands it over once the
 * list of owed work lets it `go`, and the list goes on once it has `left`: the Harness Adapter has
 * it, or the Host gave it up.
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

/** The message a Turn started with. */
export interface FirstMessage {
  readonly owed: OwedMessage;
  readonly start: HandedStart;
  /** Whether its Turn moves to no new stream any more: it does once, and a continuation at each try. */
  readonly moved: boolean;
  /** For DM Bench's own message, how the try under way comes out; null for one of the user's. */
  readonly outcome: Deferred.Deferred<TryOutcome> | null;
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
