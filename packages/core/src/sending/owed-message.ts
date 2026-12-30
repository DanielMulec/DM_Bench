import { Deferred, Effect } from "effect";

import type { TurnMessage, TurnStart } from "../harness-contract.ts";

/**
 * A saved message of the user's whose hand-over the Host owes. Its stream hands it over once the
 * list of owed work lets it `go`, and the list goes on once it has `left`: the Harness Adapter has
 * it, or the Host gave it up.
 */
export interface OwedMessage {
  readonly message: TurnMessage;
  /** Done once the Host's answer to the message's Client Request is out. */
  readonly answered: Deferred.Deferred<void>;
  readonly go: Deferred.Deferred<void>;
  readonly left: Deferred.Deferred<void>;
}

/** What a new stream starts a Turn with, beside the Harness Conversation it resumes. */
export type HandedStart = Omit<TurnStart, "resume">;

/** The message a Turn started with. */
export interface FirstMessage {
  readonly owed: OwedMessage;
  readonly start: HandedStart;
  /** Whether its Turn moved to a new stream already, which it does once. */
  readonly moved: boolean;
}

export const owedMessage = (message: TurnMessage): OwedMessage => ({
  message,
  answered: Deferred.makeUnsafe(),
  go: Deferred.makeUnsafe(),
  left: Deferred.makeUnsafe(),
});

/** The same message, to be handed over anew, to another stream. */
export const owedAnew = ({ answered, message }: OwedMessage): OwedMessage => ({
  ...owedMessage(message),
  answered,
});

/** Has the list of owed work go on past messages the Harness Adapter has, or is not to get. */
export const leaveTheList = (owed: ReadonlyArray<OwedMessage>): void => {
  for (const { left } of owed) {
    Deferred.doneUnsafe(left, Effect.void);
  }
};
