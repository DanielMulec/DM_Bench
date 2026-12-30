import type { ItemWrite } from "./session-records/changes.ts";
import type { ItemClosing, SessionItemId } from "./shapes.ts";
import { TurnMessages } from "./turn-messages.ts";

/** The Session Items of one Turn as they stand, and what of them the next save takes. */
export class RecordedItems {
  readonly #items = new Map<SessionItemId, ItemWrite>();
  readonly #changed = new Set<SessionItemId>();
  readonly #confirmed = new Set<SessionItemId>();
  readonly messages: TurnMessages;

  /** `first` is the message the Turn started with, as saved, or null for none. */
  constructor(first: ItemWrite | null) {
    this.messages = new TurnMessages(first?.id ?? null);
    if (first !== null) {
      this.#items.set(first.id, first);
    }
  }

  get byId(): ReadonlyMap<SessionItemId, ItemWrite> {
    return this.#items;
  }

  /** Takes a message sent into the Turn, as it was just saved. */
  addSaved(message: ItemWrite): void {
    this.#items.set(message.id, message);
    this.messages.set(message.id, "owed");
  }

  change(item: ItemWrite): void {
    this.#items.set(item.id, item);
    this.#changed.add(item.id);
  }

  /** Closes an open message of the user's as confirmed by the Harness, its second mark with it. */
  confirm(message: ItemWrite): void {
    this.change({ ...message, closing: "completed" });
    this.messages.set(message.id, "confirmed");
    this.#confirmed.add(message.id);
  }

  /**
   * Notes that the Harness never read a message, which its closing then says, also after the Turn's
   * end. How far its hand-over had come before; null, and nothing is noted, once that is settled.
   */
  neverRead(id: SessionItemId): "owed" | "handed" | null {
    const before = this.messages.is(id, "handed") ? "handed" : "owed";
    if (!this.messages.is(id, before)) {
      return null;
    }
    this.messages.set(id, "neverRead");
    const item = this.#items.get(id);
    if (item?.closing === "cancelled" && this.messages.closingAtTheEnd(item) === "interrupted") {
      this.change({ ...item, closing: "interrupted" });
    }
    return before;
  }

  close(
    closing: ItemClosing | ((item: ItemWrite) => ItemClosing),
    closes: (item: ItemWrite) => boolean,
  ): void {
    for (const item of this.#items.values()) {
      if (item.closing === null && closes(item)) {
        this.change({ ...item, closing: typeof closing === "string" ? closing : closing(item) });
      }
    }
  }

  find(is: (item: ItemWrite) => boolean): ItemWrite | undefined {
    return [...this.#items.values()].find(is);
  }

  some(is: (item: ItemWrite) => boolean): boolean {
    return [...this.#items.values()].some(is);
  }

  /** What changed since the last save, which it leaves as saved. */
  takeChanges() {
    const items = [...this.#changed].flatMap((id) => this.#items.get(id) ?? []);
    const confirmed = [...this.#confirmed];
    this.#changed.clear();
    this.#confirmed.clear();
    return { items, confirmed };
  }
}
