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

export const journalCharacterLimits = { whole: 256_000, additions: 800_000 } as const;

const written = { ref: DraftRef, at: Schema.Finite, run: Schema.String };
const FieldEdit = Schema.TaggedStruct("Whole", { ...written, draft: Schema.NullOr(DraftFields) });
const Addition = Schema.TaggedStruct("Addition", { ...written, returned: UnsentDraft });
const Entry = Schema.Union([FieldEdit, Addition]);
type Entry = typeof Entry.Type;

const readList = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(Schema.Unknown)));
const readEntry = Schema.decodeUnknownOption(Entry);
const readTime = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Int));

const charactersOf = (entries: ReadonlyArray<Entry>): number => JSON.stringify(entries).length;

const isAddition = Schema.is(Addition);
const isFieldEdit = Schema.is(FieldEdit);
const isRemoval = (entry: Entry) => isFieldEdit(entry) && entry.draft === null;
const holdsFields = (entry: Entry) => isFieldEdit(entry) && entry.draft !== null;

type Written = Pick<DraftEdit, "ref" | "at">;

const isUpTo =
  ({ at, ref }: Written) =>
  (entry: Entry) =>
    draftKey(entry.ref) === draftKey(ref) && entry.at <= at;

const leavesNoFieldOf =
  (edit: DraftEdit, run: string) =>
  (entry: Entry): boolean =>
    isUpTo(edit)(entry) &&
    (edit.draft === null || isWholeDraft(edit.draft) || (entry.run === run && isFieldEdit(entry)));

export interface Journal {
  /**
   * What earlier runs of the page left, in the order it was changed; undefined when that cannot be
   * read.
   */
  readonly ofEarlierRuns: () => ReadonlyArray<Entry> | undefined;
  /**
   * The latest change that it can tell of, also of those that are in the database; 0 when it can
   * tell of none.
   */
  readonly latest: () => number;
  /**
   * Holds the edits in place of what it held of their drafts, but what an earlier run left of a
   * field that an edit does not name. The smallest are held first, and one past the limit is left
   * out; that nothing was left of a draft is always held.
   */
  readonly hold: (edits: ReadonlyArray<DraftEdit>) => void;
  /** Holds what is handed back to a draft, unless it is past the limit. */
  readonly add: (ref: DraftRef, returned: UnsentDraft, at: number) => void;
  /** Drops what this run left of the draft, but that nothing was left of it. */
  readonly withdraw: (ref: DraftRef) => void;
  /**
   * Drops what it holds of the drafts up to each one's time, but an entry that alone tells the
   * next run how late a change was.
   */
  readonly dropUpTo: (changes: ReadonlyArray<Written>) => void;
  /**
   * Has the next run know of a change at that time, before it is in the database, and gives the
   * latest time that the next run knows of: an earlier one when this one was refused, undefined
   * when that cannot be read.
   */
  readonly reserve: (at: number) => number | undefined;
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
  const readNoted = (): number | undefined => {
    const item = readItem(latestItem);
    return item === undefined ? undefined : Option.getOrElse(readTime(item), () => 0);
  };
  const readTimes = (): ReadonlyArray<number> | undefined => readEntries()?.map(({ at }) => at);
  const raiseNoted = (at: number): number | undefined => {
    const noted = readNoted();
    if (noted === undefined || noted >= at) {
      return noted;
    }
    writeItem(latestItem, String(at));
    return readNoted();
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
    latest: () => Math.max(readNoted() ?? 0, ...(readTimes() ?? [])),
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
        if (
          entry.draft === null ||
          charactersOf(next.filter(holdsFields)) <= journalCharacterLimits.whole
        ) {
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
      if (charactersOf(entries.filter(isAddition)) <= journalCharacterLimits.additions) {
        writeEntries(entries);
      }
    },
    withdraw: (ref) => {
      const entries = readEntries() ?? [];
      const left = entries.filter(
        (entry) => entry.run !== run || draftKey(entry.ref) !== draftKey(ref) || isRemoval(entry),
      );
      if (left.length < entries.length) {
        writeEntries(left);
      }
    },
    dropUpTo: (changes) => {
      const entries = readEntries() ?? [];
      const isWritten = changes.map(isUpTo);
      const dropping = entries.filter((entry) => isWritten.some((covers) => covers(entry)));
      if (dropping.length > 0) {
        const noted = raiseNoted(Math.max(...dropping.map(({ at }) => at))) ?? 0;
        writeEntries(entries.filter((entry) => !dropping.includes(entry) || entry.at > noted));
      }
    },
    reserve: (at) => {
      const noted = raiseNoted(at);
      if (noted === undefined) {
        return undefined;
      }
      if (noted >= at) {
        return at;
      }
      const times = readTimes();
      return times === undefined ? undefined : Math.min(at, Math.max(noted, ...times));
    },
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
          isFieldEdit(entry)
            ? entry.draft
            : withHandedBack(before?.draft ?? nothingUnsent, entry.returned),
        ),
      });
    }
  }
  return changes;
};
