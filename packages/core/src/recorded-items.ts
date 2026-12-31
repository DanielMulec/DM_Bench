import type { ItemWrite, QueueChange } from "./session-records/changes.ts";
import { UserMessage } from "./shapes.ts";
import type { ItemClosing, SessionItemId } from "./shapes.ts";
import { TurnMessages } from "./turn-messages.ts";

/** The Session Items of one Turn as they stand, and what of them the next save takes. */
export class RecordedItems {
  readonly #items = new Map<SessionItemId, ItemWrite>();
  readonly #changed = new Set<SessionItemId>();
  readonly #confirmed = new Set<SessionItemId>();
  #queue: ReadonlyArray<QueueChange> = [];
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

  /** Takes a Session Item as it was just saved, with nothing of it left to save. */
  noteSaved(item: ItemWrite): void {
    this.#items.set(item.id, item);
    this.#changed.delete(item.id);
  }

  /** Takes a message sent into the Turn, as it was just saved. */
  addSaved(message: ItemWrite): void {
    this.noteSaved(message);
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
   * end, as `closeAtTheEnd` closes it. How far its hand-over had come before; null, and nothing is
   * noted, once that is settled.
   */
  neverRead(id: SessionItemId, goesBack: boolean): "owed" | "handed" | null {
    const before = this.messages.is(id, "handed") ? "handed" : "owed";
    if (!this.messages.is(id, before)) {
      return null;
    }
    this.messages.set(id, "neverRead");
    const item = this.#items.get(id);
    if (item?.closing === "cancelled" && this.messages.closingAtTheEnd(item) === "interrupted") {
      this.#closeAsItEnds(item, goesBack);
    }
    return before;
  }

  close(closing: ItemClosing, closes: (item: ItemWrite) => boolean): void {
    for (const item of this.#items.values()) {
      if (item.closing === null && closes(item)) {
        this.change({ ...item, closing });
      }
    }
  }

  /**
   * Closes what the Turn's end closes, messages as `TurnMessages` says. With `goesBack`, as where no
   * stop was handed to the Turn, a message sent into it and never handed over goes back to the queue.
   */
  closeAtTheEnd(closes: (item: ItemWrite) => boolean, goesBack: boolean): void {
    for (const item of this.#items.values()) {
      if (item.closing === null && closes(item)) {
        this.#closeAsItEnds(item, goesBack);
      }
    }
  }

  #closeAsItEnds(item: ItemWrite, goesBack: boolean): void {
    const closing = this.messages.closingAtTheEnd(item);
    const { content } = item;
    if (content._tag !== "UserMessage" || closing !== "interrupted" || !goesBack) {
      this.change({ ...item, closing });
      return;
    }
    const { images, queuedAs, sentBy, text } = content;
    const waits = new UserMessage({ images, queuedAs, sentBy, text, backInQueue: true });
    this.change({ ...item, closing, content: waits });
    this.#queue = [...this.#queue, { _tag: "BackFromItsTurn", item: item.id }];
  }

  holdTheQueue(): void {
    this.#queue = [...this.#queue, { _tag: "Held", byWaitingForTasks: null }];
  }

  some(is: (item: ItemWrite) => boolean): boolean {
    return [...this.#items.values()].some(is);
  }

  /** What changed since the last save, which it leaves as saved. */
  takeChanges() {
    const items = [...this.#changed].flatMap((id) => this.#items.get(id) ?? []);
    const confirmed = [...this.#confirmed];
    const queue = this.#queue;
    this.#changed.clear();
    this.#confirmed.clear();
    this.#queue = [];
    return { items, confirmed, queue };
  }
}
