import { Deferred, Effect } from "effect";

import type { TurnMessage, TurnStart } from "../harness-contract.ts";

/**
 * A saved message of the user's whose hand-over the Host owes. Its stream hands it over once the
 * list of owed work lets it `go`, and the list goes on once it has `left`: handed over or given up.
 */
export interface OwedMessage {
  readonly message: TurnMessage;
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
  go: Deferred.makeUnsafe(),
  left: Deferred.makeUnsafe(),
});

/** Has the list of owed work go on past messages that are handed over, or are not to be any more. */
export const leaveTheList = (owed: ReadonlyArray<OwedMessage>): void => {
  for (const { left } of owed) {
    Deferred.doneUnsafe(left, Effect.void);
  }
};
