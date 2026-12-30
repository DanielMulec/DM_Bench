import type { HarnessReport } from "@dm-bench/core/host";
import { SessionItemId } from "@dm-bench/core/shapes";
import { Option, Schema } from "effect";

const decodeNote = Schema.decodeUnknownOption(
  Schema.Struct({
    type: Schema.Literal("command_lifecycle"),
    command_uuid: Schema.String,
    state: Schema.Literals(["started", "cancelled", "discarded", "refused"]),
  }),
);

/** The report that Claude Code took the message it names by `id`, its own id for it too. */
export const takenAs = (id: string): HarnessReport => ({
  _tag: "MessageTaken",
  id: SessionItemId.make(id),
  rawId: id,
});

/**
 * The user's messages that Claude Code has not taken, under their ids: those of the running Turn,
 * and those of the Turns before it, of which Claude Code can still tell what became of them.
 */
export class UntakenMessages {
  #first: string | null;
  readonly #holding = new Set<string>();
  readonly #ofEndedTurns = new Set<string>();
  readonly #started = new Set<string>();
  // A late result can name a message taken long before, so the Turn of each is kept (#101).
  readonly #turnOf = new Map<string, number>();
  #turn = 0;
  #endWaits = false;

  /** `first` is the message the stream opens with, which no earlier turn's result can precede. */
  constructor(first: string) {
    this.#first = first;
    this.#turnOf.set(first, this.#turn);
  }

  turnOver(): void {
    this.#turn += 1;
    for (const id of [...(this.#first === null ? [] : [this.#first]), ...this.#holding]) {
      this.#ofEndedTurns.add(id);
    }
    this.#first = null;
    this.#holding.clear();
    this.#endWaits = false;
  }

  /** Notes the message of a next Turn, handed in on the open stream. */
  startsATurn(id: string): void {
    this.#first = id;
    this.sentIntoTheTurn(id);
  }

  sentIntoTheTurn(id: string): void {
    this.#holding.add(id);
    this.#turnOf.set(id, this.#turn);
  }

  /** Whether the messages a result is tied to are, each of them, of a Turn that has ended. */
  areOfEndedTurns(ids: ReadonlyArray<string>): boolean {
    return ids.length > 0 && ids.every((id) => (this.#turnOf.get(id) ?? this.#turn) < this.#turn);
  }

  /** Whether Claude Code has told nothing yet of the message the running Turn started with. */
  get firstIsUntaken(): boolean {
    return this.#first !== null;
  }

  /** Notes that Claude Code took a message; whether it was one of them. */
  taken(id: string): boolean {
    const ofTheTurn = this.#remove(id);
    if (ofTheTurn) {
      this.#endWaits = false;
    }
    return ofTheTurn || this.#ofEndedTurns.delete(id);
  }

  #isUnresolved(id: string): boolean {
    return id === this.#first || this.#holding.has(id) || this.#ofEndedTurns.has(id);
  }

  #remove(id: string): boolean {
    this.#started.delete(id);
    const isFirst = id === this.#first;
    this.#first = isFirst ? null : this.#first;
    return this.#holding.delete(id) || isFirst;
  }

  /** Whether a completed result leaves the Turn open, as Claude Code takes one of them next. */
  holdsTheEnd(): boolean {
    this.#endWaits = this.#holding.size > 0;
    return this.#endWaits;
  }

  /** Whether a completed result held the Turn's end up for messages that are all dropped by now. */
  get letsTheEndGo(): boolean {
    return this.#endWaits && this.#holding.size === 0;
  }

  // Only a drop before the start note proves that Claude Code never took a message; "queued" and
  // "completed" alone prove nothing, as in Orca (#101). The Agent SDK's types leave the notes out.
  /**
   * The message Claude Code notes it dropped unstarted, by its id, if `message` is such a note, and
   * whether the running Turn started with it.
   */
  dropped(message: unknown): { readonly id: string; readonly isFirst: boolean } | undefined {
    const note = Option.getOrUndefined(decodeNote(message));
    if (note === undefined) {
      return undefined;
    }
    const { command_uuid: id, state } = note;
    if (state === "started") {
      if (this.#isUnresolved(id)) {
        this.#started.add(id);
      }
      return undefined;
    }
    if (this.#started.has(id)) {
      return undefined;
    }
    const isFirst = id === this.#first;
    return this.#remove(id) || this.#ofEndedTurns.delete(id) ? { id, isFirst } : undefined;
  }
}
