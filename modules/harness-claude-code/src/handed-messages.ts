import type { HarnessReport, TurnIdentity } from "@dm-bench/core/host";
import type { SessionItemId } from "@dm-bench/core/shapes";

import type { SettingsOfNextTurn } from "./running-process.ts";
import type { Translation } from "./translation.ts";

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

/** What is known of the prompt Claude Code reads, by a message's place in it. */
interface Prompt {
  readonly wasRead: (place: number) => boolean;
  readonly takeBackUnread: (place: number) => void;
}

/**
 * The user's messages the Harness Adapter was given on a stream, until its query ends: one that
 * Claude Code did not read from the prompt by then reached no process (ADR 0025).
 */
export class HandedMessages {
  readonly #prompt: Prompt;
  readonly #places = new Map<SessionItemId, number | null>();
  readonly #turnsBegunWith = new Map<SessionItemId, number>();
  readonly #turnsOfItsOwn = new Map<string, number>();
  #first: SessionItemId;
  readonly #closedTurns = new Set<number>();
  #over = false;

  /** `opensThePrompt` is the message the Turn numbered `turn`, the stream's first, starts with. */
  constructor(opensThePrompt: SessionItemId, turn: number, prompt: Prompt) {
    this.#prompt = prompt;
    this.#first = opensThePrompt;
    this.#turnsBegunWith.set(opensThePrompt, turn);
    this.#places.set(opensThePrompt, 0);
  }

  get over(): boolean {
    return this.#over;
  }

  /** Whether Claude Code has not read the message of the Turn begun last. */
  get firstUnread(): boolean {
    return this.#isUnread(this.#first);
  }

  #isUnread(id: SessionItemId): boolean {
    const place = this.#places.get(id);
    return place !== undefined && (place === null || !this.#prompt.wasRead(place));
  }

  /** Notes the message that the user's Turn numbered `turn` starts with. */
  begun(id: SessionItemId, turn: number): void {
    this.#first = id;
    this.#turnsBegunWith.set(id, turn);
    this.#places.set(id, null);
  }

  /** Notes the Turn numbered `turn` where the reports tell that Claude Code began it by itself. */
  noteItsOwnTurn(reports: ReadonlyArray<HarnessReport>, turn: number): void {
    for (const report of reports) {
      if (report._tag === "TurnStarted") {
        this.#turnsOfItsOwn.set(report.turn, turn);
      }
    }
  }

  sentInto(id: SessionItemId): void {
    this.#places.set(id, null);
  }

  closeTurn(turn: number): void {
    this.#closedTurns.add(turn);
  }

  /** Whether the Turn takes no message any more, as one that the stream never ran does not either. */
  isClosed(turn: TurnIdentity): boolean {
    const number =
      turn._tag === "User"
        ? this.#turnsBegunWith.get(turn.message)
        : this.#turnsOfItsOwn.get(turn.turn);
    return number === undefined || this.#closedTurns.has(number);
  }

  /** Hands a message in with `handIn`, which gives its place, unless it was taken back meanwhile. */
  handIn(id: SessionItemId, handIn: () => number): void {
    if (this.#places.has(id)) {
      this.#places.set(id, handIn());
    }
  }

  /** Reports a message never read that is not handed in, as when its Turn ended before. */
  withheld(id: SessionItemId): ReadonlyArray<HarnessReport> {
    return this.#places.delete(id) ? [{ _tag: "MessageNeverRead", id, streamEnds: false }] : [];
  }

  // Claude Code would answer a message left in its prompt in a turn of its own, after its Turn
  // ended without it (#101).
  /** Takes back every message Claude Code has not read, and reports each as never read. */
  takeBackUnread(): ReadonlyArray<HarnessReport> {
    return this.#unread().flatMap((id) => {
      const place = this.#places.get(id);
      if (typeof place === "number") {
        this.#prompt.takeBackUnread(place);
      }
      return this.withheld(id);
    });
  }

  #unread(): ReadonlyArray<SessionItemId> {
    return [...this.#places.keys()].filter((id) => this.#isUnread(id));
  }

  /** Notes that the query is ending, so that nothing more is handed to it. */
  queryEnding(): void {
    this.#over = true;
  }

  /** Notes that the query has ended; a `MessageNeverRead` for each message it never read. */
  queryEnded(): ReadonlyArray<HarnessReport> {
    this.#over = true;
    const unread = this.#unread();
    this.#places.clear();
    return unread.map((id) => ({ _tag: "MessageNeverRead", id, streamEnds: true }));
  }
}

/**
 * The reports, where they hold the end of a Turn with a `MessageNeverRead` before it for each message
 * Claude Code has not read by then. An end that comes before Claude Code read the message its Turn
 * starts with, with no stop of the user's, can be an earlier turn's, so it takes nothing back.
 */
export const unreadBeforeTheEnd = (
  reports: ReadonlyArray<HarnessReport>,
  messages: HandedMessages,
  { idle, isStopped, turnNumber }: Pick<Translation, "idle" | "isStopped" | "turnNumber">,
): ReadonlyArray<HarnessReport> => {
  const place = reports.findIndex(({ _tag }) => _tag === "TurnEnded");
  const end = reports[place];
  if (end?._tag !== "TurnEnded" || !idle) {
    return reports;
  }
  // Claude Code takes a message handed in just after it completed its work, too (#48).
  if (end.reason !== "completed") {
    messages.closeTurn(turnNumber);
  }
  if (messages.firstUnread && !isStopped) {
    return reports;
  }
  return [...reports.slice(0, place), ...messages.takeBackUnread(), ...reports.slice(place)];
};
