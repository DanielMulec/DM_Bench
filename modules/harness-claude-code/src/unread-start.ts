import type { HarnessReport } from "@dm-bench/core/host";
import type { SessionItemId } from "@dm-bench/core/shapes";

import type { SettingsOfNextTurn } from "./running-process.ts";

/** What follows once Claude Code answered what was set before a next Turn's message. */
export type AfterTheSettings =
  | { readonly _tag: "handIn" }
  | { readonly _tag: "withheld" }
  | { readonly _tag: "givenUp"; readonly words: string | null }
  | { readonly _tag: "queryOver" };

/**
 * What follows for the message of a next Turn once Claude Code answered its settings, as the Turn
 * `runs` and the query is `over` or not then.
 */
export const afterTheSettings = (
  answer: SettingsOfNextTurn,
  runs: boolean,
  over: boolean,
): AfterTheSettings => {
  if (over) {
    return { _tag: "queryOver" };
  }
  if (!runs) {
    return { _tag: "withheld" };
  }
  return answer._tag === "Taken" ? { _tag: "handIn" } : { _tag: "givenUp", words: answer.words };
};

/**
 * The message of the Turn that `StartTurn` began last on a stream, until Claude Code read it from
 * the prompt: one it never read before its query ended reached no process (ADR 0025).
 */
export class UnreadStart {
  readonly #wasRead: (place: number) => boolean;
  #handed: { readonly id: SessionItemId; place: number | null } | null = null;
  #over = false;

  /** `wasRead` tells whether Claude Code read the prompt's message at a place. */
  constructor(wasRead: (place: number) => boolean) {
    this.#wasRead = wasRead;
  }

  /** Whether Claude Code's query has ended. */
  get over(): boolean {
    return this.#over;
  }

  /** Whether Claude Code has not read the message of the Turn that `StartTurn` began last. */
  get unread(): boolean {
    const handed = this.#handed;
    return handed !== null && (handed.place === null || !this.#wasRead(handed.place));
  }

  /** Notes the message of a Turn that `StartTurn` begins. */
  begun(id: SessionItemId): void {
    this.#handed = { id, place: null };
  }

  /** Notes the place in the prompt at which that message was handed in. */
  handedIn(place: number): void {
    if (this.#handed !== null) {
      this.#handed.place = place;
    }
  }

  /** Forgets that message, as when its Turn ended before it was handed in. */
  withheld(): void {
    this.#handed = null;
  }

  /** Notes that the query is ending, so that nothing more is handed to it. */
  queryEnding(): void {
    this.#over = true;
  }

  /** Notes that the query has ended; a `MessageNeverRead` for the message it never read. */
  queryEnded(): ReadonlyArray<HarnessReport> {
    this.#over = true;
    const id = this.unread ? this.#handed?.id : undefined;
    this.#handed = null;
    return id === undefined ? [] : [{ _tag: "MessageNeverRead", id }];
  }
}
