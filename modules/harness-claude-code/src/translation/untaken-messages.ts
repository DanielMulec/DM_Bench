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

/** The user's messages of the running Turn that Claude Code has not taken, under their ids. */
export class UntakenMessages {
  #first: string | null;
  readonly #holding = new Set<string>();
  readonly #started = new Set<string>();
  #endWaits = false;

  /** `first` is the message the stream opens with, which no earlier turn's result can precede. */
  constructor(first: string) {
    this.#first = first;
  }

  /** Forgets them, as when the Turn has ended. */
  clear(): void {
    this.#first = null;
    this.#holding.clear();
    this.#started.clear();
    this.#endWaits = false;
  }

  /** Notes the message of a next Turn, handed in on the open stream. */
  startsATurn(id: string): void {
    this.#first = id;
    this.#holding.add(id);
  }

  sentIntoTheTurn(id: string): void {
    this.#holding.add(id);
  }

  /** Notes that Claude Code took a message; whether it was one of them. */
  taken(id: string): boolean {
    if (!this.#remove(id)) {
      return false;
    }
    this.#endWaits = false;
    return true;
  }

  #remove(id: string): boolean {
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
  /** The message Claude Code notes it dropped unstarted, by its id, if `message` is such a note. */
  dropped(message: unknown): { readonly id: string; readonly isFirst: boolean } | undefined {
    const note = Option.getOrUndefined(decodeNote(message));
    if (note === undefined) {
      return undefined;
    }
    const { command_uuid: id, state } = note;
    if (state === "started") {
      this.#started.add(id);
      return undefined;
    }
    const isFirst = id === this.#first;
    return !this.#started.has(id) && this.#remove(id) ? { id, isFirst } : undefined;
  }
}
