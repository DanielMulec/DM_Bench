import type { ItemWrite } from "./session-records/changes.ts";
import type { ItemClosing, SessionItemId } from "./shapes.ts";

/**
 * What the Host knows of a message of the user's on its way to the Harness (ADR 0025). `owed` and
 * `neverRead` are never handed over, `handed` is possibly handed over, by the first mark alone.
 */
type HandOverState = "owed" | "handed" | "neverRead" | "confirmed";

const isMessage = ({ content }: ItemWrite) =>
  content._tag === "UserMessage" || content._tag === "ContinuationMessage";

const isOpenMessage = (item: ItemWrite) =>
  item.content._tag === "UserMessage" && item.closing === null;

/** The messages of one Turn: the one it started with, if any, and those the user sent into it. */
export class TurnMessages {
  readonly first: SessionItemId | null;
  readonly #states = new Map<SessionItemId, HandOverState>();

  constructor(first: SessionItemId | null) {
    this.first = first;
    if (first !== null) {
      this.set(first, "owed");
    }
  }

  set(id: SessionItemId, state: HandOverState): void {
    this.#states.set(id, state);
  }

  is(id: SessionItemId, state: HandOverState): boolean {
    return this.#states.get(id) === state;
  }

  /** Has the Host owe again what the Harness never read. */
  oweAgain(): void {
    for (const [id, state] of this.#states) {
      this.set(id, state === "neverRead" ? "owed" : state);
    }
  }

  /** Whether the message provably never reached the Harness. */
  neverHanded(id: SessionItemId): boolean {
    return this.is(id, "owed") || this.is(id, "neverRead");
  }

  /** Whether the Harness may still take the message, sent into the Turn, which holds its end up. */
  holdsTheEnd(item: ItemWrite): boolean {
    return isOpenMessage(item) && item.id !== this.first && !this.is(item.id, "neverRead");
  }

  /** Whether a message sent into the Turn is open and possibly handed over. */
  isInDoubt(item: ItemWrite): boolean {
    return isOpenMessage(item) && item.id !== this.first && this.is(item.id, "handed");
  }

  // A message in doubt stays an ordinary one, as in Orca (#101).
  /** How an open Session Item of the Turn closes as the Turn ends. */
  closingAtTheEnd(item: ItemWrite): ItemClosing {
    return !isMessage(item) || (item.id !== this.first && this.neverHanded(item.id))
      ? "interrupted"
      : "cancelled";
  }
}
