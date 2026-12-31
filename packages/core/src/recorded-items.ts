import type { ItemWrite, QueueChange } from "./session-records/changes.ts";
import { UserMessage } from "./shapes.ts";
import type { ItemClosing, SessionItemId, StopReason } from "./shapes.ts";
import { TurnMessages } from "./turn-messages.ts";

const marked = (
  { images, queuedAs, sentBy, text }: UserMessage,
  mark: { readonly backInQueue: true } | { readonly notSent: true },
) => new UserMessage({ images, queuedAs, sentBy, text, ...mark });

/** The Session Items of one Turn as they stand, and what of them the next save takes. */
export class RecordedItems {
  readonly #items = new Map<SessionItemId, ItemWrite>();
  readonly #changed = new Set<SessionItemId>();
  readonly #confirmed = new Set<SessionItemId>();
  #queue: ReadonlyArray<QueueChange> = [];
  #turnFailed = false;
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
   * Notes that the Harness never read a message, which then stands as the Turn's end would have left it,
   * also after that end. How far its hand-over had come before; null, and nothing is noted, once that
   * is settled.
   */
  neverRead(id: SessionItemId): "owed" | "handed" | null {
    const before = this.messages.is(id, "handed") ? "handed" : "owed";
    if (!this.messages.is(id, before)) {
      return null;
    }
    this.messages.set(id, "neverRead");
    const item = this.#items.get(id);
    if (item?.closing === "cancelled" && this.messages.closingAtTheEnd(item) === "interrupted") {
      this.#closeAsItEnds(item);
    }
    if (this.#turnFailed) {
      this.#tellUnsentStart();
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
   * Closes what the Turn's end closes, messages as `TurnMessages` says: one sent into the Turn and
   * never handed over goes back to the queue.
   */
  closeAtTheEnd(closes: (item: ItemWrite) => boolean): void {
    for (const item of this.#items.values()) {
      if (item.closing === null && closes(item)) {
        this.#closeAsItEnds(item);
      }
    }
  }

  #closeAsItEnds(item: ItemWrite): void {
    const closing = this.messages.closingAtTheEnd(item);
    const { content } = item;
    if (content._tag !== "UserMessage" || closing !== "interrupted") {
      this.change({ ...item, closing });
      return;
    }
    this.change({ ...item, closing, content: marked(content, { backInQueue: true }) });
    this.#queue = [...this.#queue, { _tag: "BackFromItsTurn", item: item.id }];
  }

  /**
   * Follows the Turn's failed end, once `closeAtTheEnd` has closed it: the queue is held, and a Queued
   * Message the Turn started with is told as not sent where it provably never reached the Harness.
   */
  failAtTheEnd(stopReason: StopReason | null): void {
    this.#turnFailed = true;
    this.#queue = [...this.#queue, { _tag: "Held", byWaitingForTasks: null }];
    this.#tellUnsentStart(stopReason?._tag === "NotSignedIn");
  }

  #tellUnsentStart(noModelGotIt = false): void {
    const { first } = this.messages;
    const start = first === null ? undefined : this.#items.get(first);
    if (first === null || start?.content._tag !== "UserMessage") {
      return;
    }
    const { notSent, queuedAs } = start.content;
    const isUnsent = noModelGotIt || this.messages.neverHanded(first);
    if (queuedAs !== null && !notSent && isUnsent) {
      this.change({ ...start, content: marked(start.content, { notSent: true }) });
    }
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
