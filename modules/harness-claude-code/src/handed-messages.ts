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
  switch (answer._tag) {
    case "Taken":
      return { _tag: "handIn" };
    case "QueryClosed":
      return { _tag: "queryOver" };
    case "NotTaken":
      return { _tag: "givenUp", words: answer.words };
  }
};

/**
 * The user's messages the Harness Adapter was given on a stream, until its query ends: one that
 * Claude Code did not read from the prompt by then reached no process (ADR 0025).
 */
export class HandedMessages {
  readonly #wasRead: (place: number) => boolean;
  readonly #places = new Map<SessionItemId, number | null>();
  #first: SessionItemId | null;
  #over = false;

  /**
   * `first` is the message the prompt opens with; `wasRead` tells whether Claude Code read the
   * prompt's message at a place.
   */
  constructor(first: SessionItemId, wasRead: (place: number) => boolean) {
    this.#wasRead = wasRead;
    this.#first = first;
    this.#places.set(first, 0);
  }

  /** Whether Claude Code's query has ended. */
  get over(): boolean {
    return this.#over;
  }

  /** Whether Claude Code has not read the message of the Turn begun last. */
  get firstUnread(): boolean {
    return this.#first !== null && this.#isUnread(this.#first);
  }

  #isUnread(id: SessionItemId): boolean {
    const place = this.#places.get(id);
    return place !== undefined && (place === null || !this.#wasRead(place));
  }

  /** Notes the message of a Turn that `StartTurn` begins. */
  begun(id: SessionItemId): void {
    this.#first = id;
    this.#places.set(id, null);
  }

  /** Notes a message sent into the running Turn. */
  sentInto(id: SessionItemId): void {
    this.#places.set(id, null);
  }

  /** Notes the place in the prompt at which a message was handed in. */
  handedIn(id: SessionItemId, place: number): void {
    this.#places.set(id, place);
  }

  /** Reports a message never read that is not handed in, as when its Turn ended before. */
  withheld(id: SessionItemId): ReadonlyArray<HarnessReport> {
    return this.#places.delete(id) ? [{ _tag: "MessageNeverRead", id }] : [];
  }

  /** Notes that the query is ending, so that nothing more is handed to it. */
  queryEnding(): void {
    this.#over = true;
  }

  /** Notes that the query has ended; a `MessageNeverRead` for each message it never read. */
  queryEnded(): ReadonlyArray<HarnessReport> {
    this.#over = true;
    const unread = [...this.#places.keys()].filter((id) => this.#isUnread(id));
    this.#places.clear();
    return unread.map((id) => ({ _tag: "MessageNeverRead", id }));
  }
}
