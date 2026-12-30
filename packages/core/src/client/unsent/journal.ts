import { Option, Schema } from "effect";

import {
  draftAfter,
  DraftFields,
  draftKey,
  DraftRef,
  isWholeDraft,
  nothingUnsent,
  UnsentDraft,
  withHandedBack,
} from "./draft.ts";
import type { DraftChange, DraftEdit } from "./draft.ts";

const entriesItem = "dm-bench/unsent-journal";
const latestItem = "dm-bench/unsent-latest";

/** In characters of the entries as they are stored. */
export const journalLimits = { whole: 256_000, additions: 800_000 } as const;

const written = { ref: DraftRef, at: Schema.Finite, run: Schema.String };
const Entry = Schema.Union([
  Schema.TaggedStruct("Whole", { ...written, draft: Schema.NullOr(DraftFields) }),
  Schema.TaggedStruct("Addition", { ...written, returned: UnsentDraft }),
]);
type Entry = typeof Entry.Type;

const readList = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(Schema.Unknown)));
const readEntry = Schema.decodeUnknownOption(Entry);
const readTime = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Int));

const charactersOf = (entries: ReadonlyArray<Entry>): number => JSON.stringify(entries).length;

const isAddition = (entry: Entry) => entry._tag === "Addition";
const holdsDraft = (entry: Entry) => entry._tag === "Whole" && entry.draft !== null;

type Written = Pick<DraftEdit, "ref" | "at">;

const isUpTo =
  ({ at, ref }: Written) =>
  (entry: Entry) =>
    draftKey(entry.ref) === draftKey(ref) && entry.at <= at;

const leavesNoFieldOf =
  (edit: DraftEdit, run: string) =>
  (entry: Entry): boolean =>
    isUpTo(edit)(entry) &&
    (edit.draft === null ||
      isWholeDraft(edit.draft) ||
      (entry.run === run && entry._tag === "Whole"));

export interface Journal {
  /**
   * What earlier runs of the page left, in the order it was changed; undefined when that cannot be
   * read.
   */
  readonly ofEarlierRuns: () => ReadonlyArray<Entry> | undefined;
  /** The latest change it knows of, also of those that are in the database. */
  readonly latest: () => number;
  /**
   * Holds the edits in place of what it held of their drafts, but what an earlier run left of a
   * field that an edit does not name. The smallest are held first, and one past the limit is left
   * out; that nothing was left of a draft is always held.
   */
  readonly hold: (edits: ReadonlyArray<DraftEdit>) => void;
  /** Holds what is handed back to a draft, unless it is past the limit. */
  readonly add: (ref: DraftRef, returned: UnsentDraft, at: number) => void;
  /** Drops what it holds of the drafts up to each one's time. */
  readonly dropUpTo: (changes: ReadonlyArray<Written>) => void;
  readonly noteLatest: (at: number) => void;
}

/**
 * The journal in the browser's `localStorage`, which takes in one synchronous step what may not
 * reach the database before the page is gone. `refused` is told why a use of it failed.
 */
export const makeJournal = (run: string, refused: (error: unknown) => void): Journal => {
  const readItem = (name: string): string | null | undefined => {
    try {
      return globalThis.localStorage.getItem(name);
    } catch (error) {
      refused(error);
      return undefined;
    }
  };
  const writeItem = (name: string, value: string) => {
    try {
      globalThis.localStorage.setItem(name, value);
    } catch (error) {
      refused(error);
    }
  };
  const removeItem = (name: string) => {
    try {
      globalThis.localStorage.removeItem(name);
    } catch (error) {
      refused(error);
    }
  };
  const readEntries = (): ReadonlyArray<Entry> | undefined => {
    const item = readItem(entriesItem);
    return item === undefined
      ? undefined
      : Option.getOrElse(readList(item), () => []).flatMap((entry) =>
          Option.toArray(readEntry(entry)),
        );
  };
  const writeEntries = (entries: ReadonlyArray<Entry>) =>
    entries.length === 0
      ? removeItem(entriesItem)
      : writeItem(entriesItem, JSON.stringify(entries));
  return {
    ofEarlierRuns: () =>
      readEntries()
        ?.filter((entry) => entry.run !== run)
        .toSorted((a, b) => a.at - b.at),
    latest: () =>
      Math.max(
        Option.getOrElse(readTime(readItem(latestItem)), () => 0),
        ...(readEntries() ?? []).map(({ at }) => at),
      ),
    hold: (edits) => {
      if (edits.length === 0) {
        return;
      }
      const smallestFirst = edits
        .map((edit) => ({ _tag: "Whole", run, ...edit }) as const)
        .toSorted((a, b) => charactersOf([a]) - charactersOf([b]));
      let entries = readEntries() ?? [];
      for (const entry of smallestFirst) {
        const isReplaced = leavesNoFieldOf(entry, run);
        const next = [...entries.filter((one) => !isReplaced(one)), entry];
        if (entry.draft === null || charactersOf(next.filter(holdsDraft)) <= journalLimits.whole) {
          entries = next;
        }
      }
      writeEntries(entries);
    },
    add: (ref, returned, at) => {
      const entries: ReadonlyArray<Entry> = [
        ...(readEntries() ?? []),
        { _tag: "Addition", ref, at, run, returned },
      ];
      if (charactersOf(entries.filter(isAddition)) <= journalLimits.additions) {
        writeEntries(entries);
      }
    },
    dropUpTo: (changes) => {
      const entries = readEntries() ?? [];
      const isDropped = changes.map(isUpTo);
      const left = entries.filter((entry) => !isDropped.some((drops) => drops(entry)));
      if (left.length < entries.length) {
        writeEntries(left);
      }
    },
    noteLatest: (at) => writeItem(latestItem, String(at)),
  };
};

/**
 * The changes the entries, in the order of their times, make to the stored drafts, by their keys.
 * An entry counts when it is newer than its draft: it takes the place of the fields it names, and
 * an addition goes after them.
 */
export const replayed = (
  stored: ReadonlyMap<string, DraftChange>,
  entries: ReadonlyArray<Entry>,
): ReadonlyMap<string, DraftChange> => {
  const changes = new Map<string, DraftChange>();
  for (const entry of entries) {
    const key = draftKey(entry.ref);
    const before = changes.get(key) ?? stored.get(key);
    if (before === undefined || before.at < entry.at) {
      changes.set(key, {
        ref: entry.ref,
        at: entry.at,
        draft: draftAfter(
          before?.draft,
          entry._tag === "Whole"
            ? entry.draft
            : withHandedBack(before?.draft ?? nothingUnsent, entry.returned),
        ),
      });
    }
  }
  return changes;
};
