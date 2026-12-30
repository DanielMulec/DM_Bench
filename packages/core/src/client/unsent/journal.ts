import { Option, Schema } from "effect";

import { draftKey, DraftRef, nothingUnsent, UnsentDraft, withHandedBack } from "./draft.ts";
import type { DraftChange } from "./draft.ts";

const entryName = "dm-bench/unsent-journal";

/** The most characters the journal holds, of whole drafts and of additions to drafts. */
export const journalLimits = { whole: 256_000, additions: 800_000 } as const;

const written = { ref: DraftRef, at: Schema.Finite, run: Schema.String };
const Entry = Schema.Union([
  Schema.TaggedStruct("Whole", { ...written, draft: Schema.NullOr(UnsentDraft) }),
  Schema.TaggedStruct("Addition", { ...written, returned: UnsentDraft }),
]);
type Entry = typeof Entry.Type;

const readEntry = Schema.decodeUnknownOption(Entry);

const readEntries = (): ReadonlyArray<Entry> => {
  try {
    const parsed: unknown = JSON.parse(globalThis.localStorage.getItem(entryName) ?? "[]");
    return Array.isArray(parsed) ? parsed.flatMap((entry) => Option.toArray(readEntry(entry))) : [];
  } catch {
    return [];
  }
};

const writeEntries = (entries: ReadonlyArray<Entry>): void => {
  try {
    if (entries.length === 0) {
      globalThis.localStorage.removeItem(entryName);
    } else {
      globalThis.localStorage.setItem(entryName, JSON.stringify(entries));
    }
  } catch {
    // A storage that cannot be written keeps nothing (#110).
  }
};

const charactersOf = (entries: ReadonlyArray<Entry>): number =>
  entries.reduce((total, entry) => total + JSON.stringify(entry).length, 0);

const isAddition = (entry: Entry) => entry._tag === "Addition";
const isWholeDraft = (entry: Entry) => entry._tag === "Whole" && entry.draft !== null;

const notUpTo = (key: string, at: number) => (entry: Entry) =>
  draftKey(entry.ref) !== key || entry.at > at;

export interface Journal {
  /** What earlier runs of the page left, each entry in the order it was written. */
  readonly ofEarlierRuns: () => ReadonlyArray<Entry>;
  /**
   * Holds the changes in place of what it held of their drafts. The smallest are held first, and
   * one past the limit is left out; that nothing was left of a draft is always held.
   */
  readonly hold: (changes: ReadonlyArray<DraftChange>) => void;
  /** Holds what is handed back to a draft, unless it is past the limit. */
  readonly add: (ref: DraftRef, returned: UnsentDraft, at: number) => void;
  /** Drops what it holds of the draft up to that time. */
  readonly dropUpTo: (key: string, at: number) => void;
}

/**
 * The journal in the browser's `localStorage`, which takes in one synchronous step what may not
 * reach the database before the page is gone.
 */
export const makeJournal = (run: string): Journal => ({
  ofEarlierRuns: () =>
    readEntries()
      .filter((entry) => entry.run !== run)
      .toSorted((a, b) => a.at - b.at),
  hold: (changes) => {
    if (changes.length === 0) {
      return;
    }
    const smallestFirst = changes
      .map((change): Entry => ({ _tag: "Whole", run, ...change }))
      .toSorted((a, b) => charactersOf([a]) - charactersOf([b]));
    let entries = readEntries();
    for (const entry of smallestFirst) {
      const next = [...entries.filter(notUpTo(draftKey(entry.ref), entry.at)), entry];
      if (!isWholeDraft(entry) || charactersOf(next.filter(isWholeDraft)) <= journalLimits.whole) {
        entries = next;
      }
    }
    writeEntries(entries);
  },
  add: (ref, returned, at) => {
    const entries: ReadonlyArray<Entry> = [
      ...readEntries(),
      { _tag: "Addition", ref, at, run, returned },
    ];
    if (charactersOf(entries.filter(isAddition)) <= journalLimits.additions) {
      writeEntries(entries);
    }
  },
  dropUpTo: (key, at) => {
    const entries = readEntries();
    const left = entries.filter(notUpTo(key, at));
    if (left.length < entries.length) {
      writeEntries(left);
    }
  },
});

/**
 * The changes the entries make to the stored drafts, by their keys. An entry counts when it is
 * newer than its draft: a whole draft takes its place, and an addition goes after it.
 */
export const replayed = (
  stored: ReadonlyMap<string, DraftChange>,
  entries: ReadonlyArray<Entry>,
): ReadonlyMap<string, DraftChange> => {
  const changes = new Map<string, DraftChange>();
  for (const entry of [
    ...entries.filter((one) => !isAddition(one)),
    ...entries.filter(isAddition),
  ]) {
    const key = draftKey(entry.ref);
    const before = changes.get(key) ?? stored.get(key);
    if (before === undefined || before.at < entry.at) {
      changes.set(key, {
        ref: entry.ref,
        at: entry.at,
        draft:
          entry._tag === "Whole"
            ? entry.draft
            : withHandedBack(before?.draft ?? nothingUnsent, entry.returned),
      });
    }
  }
  return changes;
};
