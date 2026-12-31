/**
 * What the Window keeps of unsent text, in the IndexedDB and `localStorage` of real Chromium, on a
 * clock the test moves. Each run is one load of the page.
 */
import { it } from "@effect/vitest";
import { DateTime, Effect, Exit, Fiber, Layer, Predicate, Schema, Scope } from "effect";
import { TestClock } from "effect/testing";
import { afterEach, describe, expect, vi } from "vite-plus/test";

import {
  HostId,
  ImageId,
  Project,
  ProjectId,
  ProjectWithSessions,
  QueuedMessageId,
  SessionGone,
  SessionId,
  SessionRow,
  SessionStarted,
  StoredImage,
  WholeList,
} from "../../shapes.ts";
import {
  draftsKept,
  holdDatabase,
  removalsKept,
  settled,
} from "../../test-support/unsent-storage.ts";
import {
  DraftRef,
  editDraftOf,
  editedIn,
  messageBoxDraft,
  nothingUnsent,
  UnsentDraft,
} from "./draft.ts";
import { UnsentDrafts } from "./drafts.ts";
import { journalCharacterLimits } from "./journal.ts";

const hostId = HostId.make("a-host");
const sessionId = SessionId.make("a-session");
const box: DraftRef = { hostId, sessionId, draft: messageBoxDraft };
const boxOf = (session: string): DraftRef => ({ ...box, sessionId: SessionId.make(session) });

const words = (text: string): UnsentDraft => ({ text, images: [] });
const image = {
  name: "circle.png",
  image: StoredImage.make({
    id: ImageId.make("00000000-0000-4000-8000-000000000001"),
    type: "image/png",
    size: 12,
  }),
};
const another = {
  name: "square.png",
  image: StoredImage.make({
    id: ImageId.make("00000000-0000-4000-8000-000000000002"),
    type: "image/png",
    size: 13,
  }),
};

const textsKept = async () => (await draftsKept()).map(({ draft }) => draft.text);

const untilKept = (texts: ReadonlyArray<string>) =>
  Effect.promise(() => expect.poll(textsKept).toEqual(texts));

const untilKeptIs = (draft: UnsentDraft) =>
  Effect.promise(() =>
    expect.poll(async () => (await draftsKept()).map((one) => one.draft)).toEqual([draft]),
  );

const untilRemovalsKept = (count: number) =>
  Effect.promise(() => expect.poll(removalsKept).toBe(count));

const latestItem = "dm-bench/unsent-latest";
const entriesItem = "dm-bench/unsent-journal";

const readJournal = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Array(
      Schema.Struct({
        ref: DraftRef,
        draft: Schema.optional(Schema.NullOr(UnsentDraft)),
        returned: Schema.optional(UnsentDraft),
      }),
    ),
  ),
);

const journalText = () => localStorage.getItem(entriesItem) ?? "[]";
const journalEntries = () => readJournal(journalText());
const sessionsInJournal = () => journalEntries().map(({ ref }) => ref.sessionId);
const additionsInJournal = () =>
  journalEntries().flatMap(({ ref, returned }) => (returned === undefined ? [] : [ref.sessionId]));

const readList = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Array(Schema.Unknown)));

/** What counts against the limit of that kind: how many entries, and their characters as stored. */
const countedInJournal = (kind: "Whole" | "Addition") => {
  const counted = readList(journalText()).filter(
    (entry) =>
      Predicate.isTagged(entry, kind) &&
      !(Predicate.hasProperty(entry, "draft") && entry.draft === null),
  );
  return { entries: counted.length, characters: JSON.stringify(counted).length };
};

/** Loads the page's store anew, which starts to read what was kept; `leave` ends that run. */
const startPage = Effect.gen(function* () {
  const scope = yield* Scope.make();
  const context = yield* Layer.buildWithScope(UnsentDrafts.browser, scope);
  const drafts = yield* Effect.provide(UnsentDrafts, context);
  return { drafts, leave: Scope.close(scope, Exit.void) };
});

const [one, two] = [
  QueuedMessageId.make("5b7c1a52-9f0e-4d3b-8a6c-2e4f60718293"),
  QueuedMessageId.make("c3d9e8f7-1b2a-4c5d-9e6f-708192a3b4c5"),
];

const editOf = (message: QueuedMessageId): DraftRef => ({ ...box, draft: editDraftOf(message) });

const loadPage = Effect.tap(startPage, ({ drafts }) => drafts.kept(box));

const heldDatabase = Effect.map(
  Effect.acquireRelease(Effect.promise(holdDatabase), (release) => Effect.promise(release)),
  (release) => Effect.promise(release),
);

const hidePage = Effect.sync(() => globalThis.dispatchEvent(new PageTransitionEvent("pagehide")));

const passWriteDelay = TestClock.adjust("250 millis");

/** Has the page's database refuse to open, as a browser whose storage is turned off. */
const databaseIsOff = () =>
  vi.spyOn(indexedDB, "open").mockImplementation(() => {
    throw new DOMException("The storage is turned off.", "SecurityError");
  });

/** Has the page's open database refuse, as each write asks for it, every put or every delete. */
const refuseEach = (request: "put" | "delete") =>
  vi.spyOn(IDBObjectStore.prototype, request).mockImplementation(() => {
    throw new DOMException("The disk is full.", "QuotaExceededError");
  });

const untilRefused = (requests: ReturnType<typeof refuseEach>) =>
  Effect.promise(() => expect.poll(() => requests.mock.calls.length).toBeGreaterThan(0));

const refuseJournal = () => {
  for (const change of ["setItem", "removeItem"] as const) {
    vi.spyOn(Storage.prototype, change).mockImplementation(() => {
      throw new DOMException("The storage is full.", "QuotaExceededError");
    });
  }
};

/** Has the page's journal refuse every use, as a browser whose `localStorage` is turned off. */
const turnJournalOff = () =>
  (["getItem", "setItem"] as const).map((use) =>
    vi.spyOn(Storage.prototype, use).mockImplementation(() => {
      throw new DOMException("The storage is turned off.", "SecurityError");
    }),
  );

/** Has the browser storage refuse to read that item, and nothing else. */
const refuseToRead = (item: string) => {
  const getItem = Storage.prototype.getItem;
  return vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (this: Storage, name) {
    if (name === item) {
      throw new DOMException("The storage is turned off.", "SecurityError");
    }
    return getItem.call(this, name);
  });
};

/** Has the browser storage refuse to note how late the latest change was, and nothing else. */
const refuseLatest = () => {
  const setItem = Storage.prototype.setItem;
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, name, value) {
    if (name === latestItem) {
      throw new DOMException("The storage is full.", "QuotaExceededError");
    }
    setItem.call(this, name, value);
  });
};

const rowOf = (session: string) =>
  SessionRow.make({
    id: SessionId.make(session),
    projectId: ProjectId.make("a-project"),
    title: null,
    state: "idle",
    openRequest: null,
    lastActivity: DateTime.makeUnsafe(0),
    turnEnd: null,
    lastSeen: null,
  });

const listOf = (...sessions: ReadonlyArray<string>) =>
  WholeList.make({
    projects: [
      ProjectWithSessions.make({
        project: Project.make({
          id: ProjectId.make("a-project"),
          folder: "/a/project",
          projectTrust: true,
        }),
        sessions: sessions.map(rowOf),
      }),
    ],
  });

afterEach(async () => {
  vi.restoreAllMocks();
  localStorage.clear();
  await settled(indexedDB.deleteDatabase("dm-bench-unsent"));
});

describe("what the Window keeps of unsent text", () => {
  it.effect("is written 250 ms after a change, and an emptied draft leaves no record", () =>
    Effect.gen(function* () {
      const { drafts, leave } = yield* loadPage;

      drafts.keep(box, { text: "Half a", images: [image] });
      yield* TestClock.adjust("249 millis");
      yield* untilKept([]);
      yield* TestClock.adjust("1 millis");
      yield* untilKept(["Half a"]);
      expect(yield* Effect.promise(draftsKept)).toEqual([
        {
          ref: box,
          at: expect.any(Number),
          draft: {
            text: "Half a",
            images: [
              { name: image.name, image: { id: image.image.id, type: "image/png", size: 12 } },
            ],
          },
        },
      ]);

      drafts.keep(box, nothingUnsent);
      yield* passWriteDelay;
      yield* untilKept([]);
      yield* leave;
    }),
  );

  it.effect("is there at the next load, for each Session its own", () =>
    Effect.gen(function* () {
      const first = yield* loadPage;
      first.drafts.keep(box, { text: "Here", images: [image] });
      first.drafts.keep(boxOf("another"), words("There"));
      yield* passWriteDelay;
      yield* untilKept(["Here", "There"]);
      yield* first.leave;

      const { drafts, leave } = yield* loadPage;

      expect(yield* drafts.kept(box)).toEqual({ text: "Here", images: [image] });
      expect(yield* drafts.kept(boxOf("another"))).toEqual(words("There"));
      yield* leave;
    }),
  );

  it.effect("comes from the journal when the page unloads before it is written", () =>
    Effect.gen(function* () {
      const first = yield* loadPage;
      const puts = refuseEach("put");
      first.drafts.keep(box, words("The last words"));
      yield* hidePage;
      yield* untilRefused(puts);
      yield* first.leave;
      vi.restoreAllMocks();
      expect(yield* Effect.promise(textsKept)).toEqual([]);

      const { drafts, leave } = yield* loadPage;

      expect(yield* drafts.kept(box)).toEqual(words("The last words"));
      yield* untilKept(["The last words"]);
      yield* Effect.promise(() => expect.poll(journalEntries).toEqual([]));
      yield* leave;
    }),
  );

  it.effect("takes what is handed back into the journal at once", () =>
    Effect.gen(function* () {
      const first = yield* loadPage;
      first.drafts.keep(box, words("Sent"));
      yield* passWriteDelay;
      yield* untilKept(["Sent"]);
      first.drafts.clear(box);
      yield* untilKept([]);
      refuseEach("put");

      first.drafts.handBack(box, words("Sent"));

      expect(journalEntries().at(-1)?.returned).toEqual(words("Sent"));
      yield* first.leave;
      vi.restoreAllMocks();
      const { drafts, leave } = yield* loadPage;
      expect(yield* drafts.kept(box)).toEqual(words("Sent"));
      yield* leave;
    }),
  );

  it.effect("does not come back once it was cleared, also when the removal was not written", () =>
    Effect.gen(function* () {
      const first = yield* loadPage;
      first.drafts.keep(box, words("Sent"));
      yield* passWriteDelay;
      yield* untilKept(["Sent"]);
      const puts = refuseEach("put");
      first.drafts.clear(box);
      yield* untilRefused(puts);
      yield* first.leave;
      vi.restoreAllMocks();
      yield* untilKept(["Sent"]);

      const { drafts, leave } = yield* loadPage;

      expect(yield* drafts.kept(box)).toEqual(nothingUnsent);
      yield* untilKept([]);
      yield* leave;
    }),
  );

  it.effect("applies a journal entry newer than the record, and not one that is older", () =>
    Effect.gen(function* () {
      const entry = (session: string, at: number) => ({
        _tag: "Whole",
        run: "an earlier run",
        ref: boxOf(session),
        at,
        draft: words("From the journal"),
      });
      const added = (session: string, at: number) => ({
        _tag: "Addition",
        run: "an earlier run",
        ref: boxOf(session),
        at,
        returned: words("Handed back"),
      });
      yield* TestClock.setTime(1000);
      const first = yield* loadPage;
      const sessions = ["newer", "older", "added", "added-before"];
      for (const session of sessions) {
        first.drafts.keep(boxOf(session), words("From the record"));
      }
      yield* passWriteDelay;
      yield* untilKept(sessions.map(() => "From the record"));
      yield* first.leave;
      localStorage.setItem(
        entriesItem,
        JSON.stringify([
          entry("newer", 5000),
          entry("older", 999),
          added("added", 5000),
          added("added-before", 999),
        ]),
      );

      const { drafts, leave } = yield* loadPage;

      expect(yield* drafts.kept(boxOf("newer"))).toEqual(words("From the journal"));
      expect(yield* drafts.kept(boxOf("older"))).toEqual(words("From the record"));
      expect(yield* drafts.kept(boxOf("added"))).toEqual(words("From the record\n\nHanded back"));
      expect(yield* drafts.kept(boxOf("added-before"))).toEqual(words("From the record"));
      yield* Effect.promise(() => expect.poll(journalEntries).toEqual([]));
      yield* leave;
    }),
  );

  it.effect("leaves out of the journal what passes 256,000 characters of whole drafts", () =>
    Effect.gen(function* () {
      const { drafts, leave } = yield* loadPage;
      refuseEach("put");
      drafts.keep(boxOf("large"), words("l".repeat(150_000)));
      drafts.keep(boxOf("medium"), words("m".repeat(140_000)));
      drafts.keep(boxOf("small"), words("s".repeat(100_000)));
      drafts.clear(boxOf("sent"));

      yield* hidePage;

      expect(sessionsInJournal()).toEqual(["sent", "small", "medium"]);
      expect(journalText().length).toBeLessThanOrEqual(journalCharacterLimits.whole);
      expect(journalCharacterLimits.whole).toBe(256_000);
      yield* leave;
    }),
  );

  it.effect("leaves out of the journal what passes 800,000 characters of additions", () =>
    Effect.gen(function* () {
      const { drafts, leave } = yield* loadPage;
      refuseEach("put");
      const returned = words("r".repeat(300_000));

      for (const session of ["first", "second", "third"]) {
        drafts.handBack(boxOf(session), returned);
      }

      expect(additionsInJournal()).toEqual(["first", "second"]);
      expect(countedInJournal("Addition").characters).toBeLessThanOrEqual(
        journalCharacterLimits.additions,
      );
      expect(journalCharacterLimits.additions).toBe(800_000);
      yield* leave;
    }),
  );

  it.effect("keeps and removes a second draft of a Session without the first", () =>
    Effect.gen(function* () {
      const second: DraftRef = { ...box, draft: "a-second-one" };
      const first = yield* loadPage;
      first.drafts.keep(box, words("Unsent"));
      first.drafts.keep(second, words("Being edited"));
      yield* passWriteDelay;
      yield* Effect.promise(() => expect.poll(textsKept).toHaveLength(2));
      yield* first.leave;

      const { drafts, leave } = yield* loadPage;
      expect(yield* drafts.kept(second)).toEqual(words("Being edited"));
      drafts.clear(second);

      yield* untilKept(["Unsent"]);
      expect(yield* drafts.kept(box)).toEqual(words("Unsent"));
      expect(yield* drafts.kept(second)).toEqual(nothingUnsent);
      yield* leave;
    }),
  );

  it.effect("names a Session's drafts that something is left of, on the next page too", () =>
    Effect.gen(function* () {
      const first = yield* loadPage;
      first.drafts.keep(box, words("My own"));
      first.drafts.keep(editOf(one), words("An edit"));
      first.drafts.keep(editOf(two), words("Another"));
      first.drafts.keep(boxOf("another-session"), words("Of another"));
      first.drafts.clear(editOf(two));
      const now = yield* first.drafts.draftsOf(box);
      yield* hidePage;
      yield* first.leave;
      const next = yield* startPage;
      const after = yield* next.drafts.draftsOf(box);
      yield* next.leave;

      expect(new Set(now)).toEqual(new Set([messageBoxDraft, editOf(one).draft]));
      expect(new Set(after)).toEqual(new Set(now));
      expect(now.flatMap((draft) => editedIn(draft) ?? [])).toEqual([one]);
      expect(editedIn("queued-message/no-id")).toBeNull();
    }),
  );

  it.effect(
    "of an edit keep what it was begun from, also once it is emptied, until it is closed",
    () =>
      Effect.gen(function* () {
        const asSent = words("As sent");
        const first = yield* loadPage;
        first.drafts.keep(editOf(one), { ...asSent, editedFrom: asSent });
        first.drafts.keep(editOf(one), { text: "" });
        yield* hidePage;
        yield* first.leave;
        const next = yield* startPage;
        const emptied = yield* next.drafts.kept(editOf(one));
        next.drafts.keep(editOf(one), { editedFrom: words("As saved") });
        next.drafts.keep(editOf(one), { text: "As typed" });
        yield* hidePage;
        yield* next.leave;
        const last = yield* startPage;
        const typed = yield* last.drafts.kept(editOf(one));
        last.drafts.clear(editOf(one));
        const closed = yield* last.drafts.draftsOf(box);
        yield* last.leave;

        expect(emptied).toEqual({ ...words(""), editedFrom: asSent });
        expect(typed).toEqual({ ...words("As typed"), editedFrom: words("As saved") });
        expect(closed).toEqual([]);
      }),
  );

  it.effect("goes with its Session, once the list tells that one gone or no longer holds it", () =>
    Effect.gen(function* () {
      const elsewhere: DraftRef = { ...box, hostId: HostId.make("another-host") };
      const first = yield* loadPage;
      first.drafts.keep(box, words("Of the deleted Session"));
      first.drafts.keep({ ...box, draft: "a-second-one" }, words("Of the deleted Session too"));
      first.drafts.keep(boxOf("not-listed"), words("Of one deleted while the page was gone"));
      first.drafts.keep(elsewhere, words("Of another Host"));
      yield* passWriteDelay;
      yield* Effect.promise(() => expect.poll(textsKept).toHaveLength(4));

      first.drafts.followList(hostId, SessionGone.make({ sessionId }));
      yield* Effect.promise(() => expect.poll(textsKept).toHaveLength(2));
      first.drafts.keep(box, words("Late"));
      first.drafts.handBack(box, words("Later"));
      yield* passWriteDelay;
      yield* first.leave;

      const { drafts, leave } = yield* loadPage;
      drafts.followList(hostId, WholeList.make({ projects: [] }));

      yield* untilKept(["Of another Host"]);
      yield* leave;
    }),
  );

  it.effect.each([
    { how: "typing", fields: { text: "Typed" }, expected: { text: "Typed", images: [image] } },
    {
      how: "attaching",
      fields: { images: [another] },
      expected: { text: "Kept", images: [another] },
    },
  ])("keeps, on $how before it was read, what else was kept", ({ expected, fields }) =>
    Effect.gen(function* () {
      const first = yield* loadPage;
      first.drafts.keep(box, { text: "Kept", images: [image] });
      yield* passWriteDelay;
      yield* untilKept(["Kept"]);
      yield* first.leave;
      const release = yield* heldDatabase;
      const { drafts, leave } = yield* startPage;

      drafts.keep(box, fields);

      yield* release;
      expect(yield* drafts.kept(box)).toEqual(expected);
      yield* untilKept(["Kept"]);
      yield* passWriteDelay;
      yield* untilKeptIs(expected);
      yield* leave;
    }),
  );

  it.effect("keeps what else was kept when the page unloads before it was read", () =>
    Effect.gen(function* () {
      const first = yield* loadPage;
      const puts = refuseEach("put");
      first.drafts.keep(box, { text: "From the journal", images: [image] });
      yield* hidePage;
      yield* untilRefused(puts);
      yield* first.leave;
      vi.restoreAllMocks();
      const release = yield* heldDatabase;
      const second = yield* startPage;
      second.drafts.keep(box, { text: "Typed" });
      yield* hidePage;
      yield* second.leave;
      yield* release;

      const { drafts, leave } = yield* loadPage;

      expect(yield* drafts.kept(box)).toEqual({ text: "Typed", images: [image] });
      yield* untilKeptIs({ text: "Typed", images: [image] });
      yield* leave;
    }),
  );

  it.effect("writes at once what the journal held, and an edit made meanwhile 250 ms later", () =>
    Effect.gen(function* () {
      const first = yield* loadPage;
      const puts = refuseEach("put");
      first.drafts.keep(boxOf("a-journaled-one"), words("From the journal"));
      yield* hidePage;
      yield* untilRefused(puts);
      yield* first.leave;
      vi.restoreAllMocks();
      const release = yield* heldDatabase;
      const { drafts, leave } = yield* startPage;
      drafts.keep(box, words("Typed"));
      yield* release;

      yield* untilKept(["From the journal"]);
      yield* TestClock.adjust("249 millis");
      yield* untilKept(["From the journal"]);
      yield* TestClock.adjust("1 millis");
      yield* untilKept(["From the journal", "Typed"]);
      yield* leave;
    }),
  );

  it.effect("removes at once what was sent before it was read", () =>
    Effect.gen(function* () {
      const first = yield* loadPage;
      first.drafts.keep(box, words("Kept"));
      yield* passWriteDelay;
      yield* untilKept(["Kept"]);
      yield* first.leave;
      const release = yield* heldDatabase;
      const { drafts, leave } = yield* startPage;

      drafts.clear(box);

      yield* release;
      yield* untilKept([]);
      expect(yield* drafts.kept(box)).toEqual(nothingUnsent);
      yield* leave;
    }),
  );

  it.effect("is newer than what was kept, also typed after the clock was set back", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(10_000);
      const first = yield* loadPage;
      first.drafts.keep(box, words("Kept"));
      yield* passWriteDelay;
      yield* untilKept(["Kept"]);
      yield* first.leave;
      yield* TestClock.setTime(1000);
      const release = yield* heldDatabase;
      const second = yield* startPage;
      second.drafts.keep(box, words("Typed"));
      yield* hidePage;
      yield* second.leave;
      yield* release;

      const { drafts, leave } = yield* loadPage;

      expect(yield* drafts.kept(box)).toEqual(words("Typed"));
      yield* leave;
    }),
  );

  /** Types into the box on a page that is gone before it has read what was kept. */
  const typeOnAPageThatReadsNothing = (text: string) =>
    Effect.scoped(
      Effect.gen(function* () {
        const release = yield* heldDatabase;
        const { drafts, leave } = yield* startPage;
        drafts.keep(box, words(text));
        yield* hidePage;
        yield* leave;
        yield* release;
      }),
    );

  it.effect("is newer than a write that the page did not live to see, on a clock set back", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(10_000);
      const first = yield* loadPage;
      const release = yield* heldDatabase;
      first.drafts.keep(box, words("Kept"));
      yield* passWriteDelay;
      yield* first.leave;
      yield* release;
      yield* untilKept(["Kept"]);
      yield* TestClock.setTime(1000);

      yield* typeOnAPageThatReadsNothing("Typed");

      const { drafts, leave } = yield* loadPage;
      expect(yield* drafts.kept(box)).toEqual(words("Typed"));
      yield* leave;
    }),
  );

  it.effect.each([
    { before: "nothing in the journal", journaled: false },
    { before: "the journal holding it", journaled: true },
  ])(
    "is newer than what was kept while the latest time could not be noted, with $before",
    ({ journaled }) =>
      Effect.gen(function* () {
        yield* TestClock.setTime(10_000);
        const first = yield* loadPage;
        refuseLatest();
        first.drafts.keep(box, words("Kept"));
        if (journaled) {
          yield* hidePage;
        }
        yield* passWriteDelay;
        yield* untilKept(["Kept"]);
        yield* first.leave;
        vi.restoreAllMocks();
        yield* TestClock.setTime(1000);

        yield* typeOnAPageThatReadsNothing("Typed");

        const { drafts, leave } = yield* loadPage;
        expect(yield* drafts.kept(box)).toEqual(words("Typed"));
        yield* leave;
      }),
  );

  /** Types into the box, and waits until its write asked in vain for the latest time. */
  const typeWhileLatestIsRefused = Effect.fnUntraced(function* (
    drafts: UnsentDrafts["Service"],
    text: string,
  ) {
    const reads = refuseToRead(latestItem);
    drafts.keep(box, words(text));
    yield* passWriteDelay;
    yield* Effect.promise(() => expect.poll(() => reads.mock.calls.flat()).toContain(latestItem));
  });

  it.effect("is written also while the latest time cannot be read", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(10_000);
      const { drafts, leave } = yield* loadPage;

      yield* typeWhileLatestIsRefused(drafts, "Typed");

      yield* untilKept(["Typed"]);
      yield* leave;
    }),
  );

  it.effect(
    "is written, and removed once sent, in the database while the journal is turned off",
    () =>
      Effect.gen(function* () {
        const off = turnJournalOff();
        const first = yield* loadPage;
        first.drafts.keep(box, words("Sent"));
        first.drafts.keep(boxOf("another"), words("Not sent"));
        yield* passWriteDelay;
        yield* untilKept(["Sent", "Not sent"]);

        first.drafts.clear(box);

        yield* untilKept(["Not sent"]);
        expect(off.every((use) => use.mock.calls.length > 0)).toBe(true);
        yield* first.leave;
        const { drafts, leave } = yield* loadPage;
        expect(yield* drafts.kept(box)).toEqual(nothingUnsent);
        expect(yield* drafts.kept(boxOf("another"))).toEqual(words("Not sent"));
        yield* leave;
      }),
  );

  it.effect("is newer than a change made while the latest time could not be read", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(10_000);
      const first = yield* loadPage;
      yield* typeWhileLatestIsRefused(first.drafts, "Kept");
      yield* untilKept(["Kept"]);
      yield* first.leave;
      vi.restoreAllMocks();
      yield* TestClock.setTime(1000);

      yield* typeOnAPageThatReadsNothing("Typed");

      const { drafts, leave } = yield* loadPage;
      expect(yield* drafts.kept(box)).toEqual(words("Typed"));
      yield* leave;
    }),
  );

  it.effect.each([
    { unread: "the latest time", item: latestItem },
    { unread: "the journal", item: entriesItem },
  ])(
    "is newer than what was kept, also typed on a clock set back while $unread cannot be read",
    ({ item }) =>
      Effect.gen(function* () {
        yield* TestClock.setTime(10_000);
        const first = yield* loadPage;
        first.drafts.keep(box, words("In the database"));
        yield* passWriteDelay;
        yield* untilKept(["In the database"]);
        yield* first.leave;
        yield* typeOnAPageThatReadsNothing("In the journal");
        expect(journalEntries().map(({ draft }) => draft)).toEqual([words("In the journal")]);
        yield* TestClock.setTime(1000);
        const reads = refuseToRead(item);

        yield* typeOnAPageThatReadsNothing("Typed");

        expect(reads.mock.calls.flat()).toContain(item);
        vi.restoreAllMocks();
        const { drafts, leave } = yield* loadPage;
        expect(yield* drafts.kept(box)).toEqual(words("Typed"));
        yield* leave;
      }),
  );

  it.effect("writes all of its changes or none", () =>
    Effect.gen(function* () {
      const { drafts, leave } = yield* loadPage;
      const deletes = refuseEach("delete");
      drafts.keep(boxOf("first"), words("One"));
      drafts.keep(boxOf("second"), words("Two"));
      yield* passWriteDelay;
      yield* untilRefused(deletes);
      expect(yield* Effect.promise(textsKept)).toEqual([]);
      vi.restoreAllMocks();

      drafts.keep(boxOf("third"), words("Three"));
      yield* passWriteDelay;

      yield* untilKept(["One", "Two", "Three"]);
      yield* leave;
    }),
  );

  it.effect("does not come back when it was sent while an older write was on its way", () =>
    Effect.gen(function* () {
      const first = yield* loadPage;
      const release = yield* heldDatabase;
      first.drafts.keep(box, words("Sent"));
      yield* passWriteDelay;

      first.drafts.clear(box);

      expect(journalEntries().map(({ draft }) => draft)).toEqual([null]);
      yield* first.leave;
      yield* release;
      yield* untilKept(["Sent"]);
      const { drafts, leave } = yield* loadPage;
      expect(yield* drafts.kept(box)).toEqual(nothingUnsent);
      yield* untilKept([]);
      yield* leave;
    }),
  );

  it.effect("does not come back from an entry that the journal could not drop", () =>
    Effect.gen(function* () {
      const first = yield* loadPage;
      const puts = refuseEach("put");
      first.drafts.keep(box, words("Sent"));
      yield* hidePage;
      yield* untilRefused(puts);
      vi.restoreAllMocks();
      refuseJournal();
      first.drafts.clear(box);
      yield* untilRemovalsKept(1);
      yield* first.leave;
      vi.restoreAllMocks();
      expect(journalEntries().map(({ draft }) => draft)).toEqual([words("Sent")]);

      const second = yield* loadPage;

      expect(yield* second.drafts.kept(box)).toEqual(nothingUnsent);
      expect(journalEntries()).toEqual([]);
      yield* second.leave;
      const third = yield* loadPage;
      yield* untilRemovalsKept(0);
      yield* third.leave;
    }),
  );

  it.effect("is only what was handed back, when its removal was not written before", () =>
    Effect.gen(function* () {
      const first = yield* loadPage;
      const emptiedAgain = boxOf("emptied-again");
      first.drafts.keep(box, words("First"));
      first.drafts.keep(emptiedAgain, words("Another"));
      yield* passWriteDelay;
      yield* untilKept(["First", "Another"]);
      const puts = refuseEach("put");
      first.drafts.keep(box, words("First plus more"));
      first.drafts.clear(box);
      first.drafts.handBack(box, words("First plus more"));
      first.drafts.keep(emptiedAgain, nothingUnsent);
      first.drafts.handBack(emptiedAgain, words("Handed back"));
      yield* untilRefused(puts);
      yield* first.leave;
      vi.restoreAllMocks();
      yield* untilKept(["First", "Another"]);

      const { drafts, leave } = yield* loadPage;

      expect(yield* drafts.kept(box)).toEqual(words("First plus more"));
      expect(yield* drafts.kept(emptiedAgain)).toEqual(words("Handed back"));
      yield* leave;
    }),
  );

  it.effect("takes what is handed back once, and drops no text that only ends alike", () =>
    Effect.gen(function* () {
      const { drafts, leave } = yield* loadPage;
      drafts.keep(box, words("Saturday"));

      drafts.handBack(box, words("Saturday"));
      expect(yield* drafts.kept(box)).toEqual(words("Saturday"));
      drafts.handBack(box, words("day"));
      expect(yield* drafts.kept(box)).toEqual(words("Saturday\n\nday"));
      drafts.handBack(box, words("day"));
      expect(yield* drafts.kept(box)).toEqual(words("Saturday\n\nday"));
      yield* leave;
    }),
  );

  it.effect.each([
    { kind: "Whole", limit: journalCharacterLimits.whole },
    { kind: "Addition", limit: journalCharacterLimits.additions },
  ] as const)(
    "holds in the journal up to the last character of its limit: $kind",
    ({ kind, limit }) =>
      Effect.gen(function* () {
        yield* TestClock.setTime(1000);
        refuseEach("put");
        const countedWith = Effect.fnUntraced(function* (...lengths: ReadonlyArray<number>) {
          localStorage.clear();
          const { drafts, leave } = yield* loadPage;
          for (const [index, length] of lengths.entries()) {
            const change = kind === "Whole" ? drafts.keep : drafts.handBack;
            change(boxOf(`session-${index}`), words("w".repeat(length)));
          }
          if (kind === "Whole") {
            drafts.clear(boxOf("sent"));
            yield* hidePage;
          }
          const counted = countedInJournal(kind);
          yield* leave;
          return counted;
        });
        const { characters } = yield* countedWith(1, 1);
        const left = limit - characters;

        expect(yield* countedWith(1, 1 + left)).toEqual({ characters: limit, entries: 2 });
        expect((yield* countedWith(1, 2 + left)).entries).toBe(1);
      }),
  );

  it.effect("tells two drafts apart whose names join to the same text", () =>
    Effect.gen(function* () {
      const { drafts, leave } = yield* loadPage;
      const one = { ...boxOf("s/n"), draft: "x" };
      const other = { ...boxOf("s"), draft: "n/x" };
      drafts.keep(one, words("One"));
      drafts.keep(other, words("Other"));

      expect(yield* drafts.kept(one)).toEqual(words("One"));
      expect(yield* drafts.kept(other)).toEqual(words("Other"));
      yield* leave;
    }),
  );

  it.effect("is not kept again for a Session that a later whole list no longer holds", () =>
    Effect.gen(function* () {
      const { drafts, leave } = yield* loadPage;
      drafts.followList(hostId, listOf(sessionId, "another"));
      drafts.keep(box, words("Sent"));
      drafts.clear(box);

      drafts.followList(hostId, listOf("another"));
      drafts.handBack(box, words("Sent"));
      drafts.keep(box, words("Sent"));
      drafts.keep(boxOf("just-started"), words("Not in the list yet"));
      drafts.followList(hostId, SessionStarted.make({ row: rowOf("just-started") }));
      drafts.keep(boxOf("another"), words("In the list"));
      yield* passWriteDelay;

      yield* untilKept(["In the list", "Not in the list yet"]);
      expect(yield* drafts.kept(box)).toEqual(nothingUnsent);
      yield* leave;
    }),
  );

  const secondOfSession: DraftRef = { ...box, draft: "a-second-one" };

  it.effect.each([
    { told: "gone", update: SessionGone.make({ sessionId }) },
    { told: "no longer listed", update: listOf("another") },
  ])(
    "does not come back when its Session is told $told before what was kept is read",
    ({ update }) =>
      Effect.gen(function* () {
        const first = yield* loadPage;
        const puts = refuseEach("put");
        first.drafts.keep(secondOfSession, words("In the journal alone"));
        yield* hidePage;
        yield* untilRefused(puts);
        yield* first.leave;
        vi.restoreAllMocks();
        const release = yield* heldDatabase;
        const second = yield* startPage;
        second.drafts.keep(box, words("Typed"));
        second.drafts.keep(boxOf("another"), words("Typed elsewhere"));

        second.drafts.followList(hostId, update);

        yield* hidePage;
        yield* second.leave;
        yield* release;
        const { drafts, leave } = yield* loadPage;
        expect(yield* drafts.kept(box)).toEqual(nothingUnsent);
        expect(yield* drafts.kept(secondOfSession)).toEqual(nothingUnsent);
        expect(yield* drafts.kept(boxOf("another"))).toEqual(words("Typed elsewhere"));
        yield* untilKept(["Typed elsewhere"]);
        yield* leave;
      }),
  );

  it.effect("is removed once read, when its Session was told gone meanwhile", () =>
    Effect.gen(function* () {
      const first = yield* loadPage;
      first.drafts.keep(box, words("Kept"));
      first.drafts.keep(secondOfSession, words("Kept too"));
      first.drafts.keep(boxOf("another"), words("Kept elsewhere"));
      yield* passWriteDelay;
      yield* Effect.promise(() => expect.poll(textsKept).toHaveLength(3));
      yield* first.leave;
      const release = yield* heldDatabase;
      const { drafts, leave } = yield* startPage;

      drafts.followList(hostId, SessionGone.make({ sessionId }));

      yield* release;
      yield* untilKept(["Kept elsewhere"]);
      expect(yield* drafts.kept(box)).toEqual(nothingUnsent);
      yield* leave;
    }),
  );

  it.effect("does not come back when emptied just before its Session is told gone", () =>
    Effect.gen(function* () {
      const first = yield* loadPage;
      first.drafts.keep(box, words("Kept"));
      first.drafts.keep(secondOfSession, words("Kept too"));
      first.drafts.keep(boxOf("another"), words("Kept elsewhere"));
      yield* passWriteDelay;
      yield* Effect.promise(() => expect.poll(textsKept).toHaveLength(3));
      const puts = refuseEach("put");
      first.drafts.keep(box, nothingUnsent);
      first.drafts.keep(secondOfSession, nothingUnsent);

      first.drafts.followList(hostId, SessionGone.make({ sessionId }));

      yield* untilRefused(puts);
      yield* first.leave;
      vi.restoreAllMocks();
      expect(yield* Effect.promise(textsKept)).toHaveLength(3);
      const { drafts, leave } = yield* loadPage;
      expect(yield* drafts.kept(box)).toEqual(nothingUnsent);
      expect(yield* drafts.kept(secondOfSession)).toEqual(nothingUnsent);
      yield* untilKept(["Kept elsewhere"]);
      yield* leave;
    }),
  );

  const pageThatReadsForLong = Effect.gen(function* () {
    const first = yield* loadPage;
    first.drafts.keep(box, { text: "Kept", images: [image] });
    yield* passWriteDelay;
    yield* untilKept(["Kept"]);
    yield* first.leave;
    const release = yield* heldDatabase;
    const page = yield* startPage;
    page.drafts.keep(box, { text: "Typed" });
    yield* TestClock.adjust("9999 millis");
    const kept = yield* Effect.forkChild(page.drafts.kept(box), { startImmediately: true });
    expect(kept.pollUnsafe()).toBeUndefined();
    yield* TestClock.adjust("1 millis");
    expect(yield* Fiber.join(kept)).toEqual(words("Typed"));
    expect(yield* page.drafts.draftsOf(box)).toEqual([messageBoxDraft]);
    return { ...page, release };
  });

  it.effect(
    "is joined to what was kept and written once that is read, also after it took long",
    () =>
      Effect.gen(function* () {
        const { drafts, leave, release } = yield* pageThatReadsForLong;

        drafts.keep(box, { text: "Typed on" });
        drafts.handBack(boxOf("another"), words("Handed back"));
        yield* release;
        yield* untilKept(["Typed on", "Handed back"]);

        expect(yield* drafts.kept(box)).toEqual({ text: "Typed on", images: [image] });
        drafts.keep(box, { images: [another] });
        yield* passWriteDelay;
        yield* Effect.promise(() =>
          expect
            .poll(async () => (await draftsKept()).map(({ draft }) => draft))
            .toEqual([{ text: "Typed on", images: [another] }, words("Handed back")]),
        );
        yield* leave;
        const next = yield* loadPage;
        expect(yield* next.drafts.kept(box)).toEqual({ text: "Typed on", images: [another] });
        yield* next.leave;
      }),
  );

  it.effect.each([
    { how: "sent", go: (drafts: UnsentDrafts["Service"]) => drafts.clear(box) },
    {
      how: "gone with its Session",
      go: (drafts: UnsentDrafts["Service"]) =>
        drafts.followList(hostId, SessionGone.make({ sessionId })),
    },
  ])("does not come back when $how while what was kept takes long to read", ({ go }) =>
    Effect.gen(function* () {
      const second = yield* pageThatReadsForLong;

      go(second.drafts);

      expect(yield* second.drafts.kept(box)).toEqual(nothingUnsent);
      yield* second.release;
      yield* untilKept([]);
      expect(yield* second.drafts.kept(box)).toEqual(nothingUnsent);
      yield* second.leave;
      const { drafts, leave } = yield* loadPage;
      expect(yield* drafts.kept(box)).toEqual(nothingUnsent);
      yield* leave;
    }),
  );

  it.effect("does not come back when it was cleared before and after the read took too long", () =>
    Effect.gen(function* () {
      const first = yield* loadPage;
      first.drafts.keep(box, words("Kept"));
      yield* passWriteDelay;
      yield* untilKept(["Kept"]);
      yield* first.leave;
      const release = yield* heldDatabase;
      const second = yield* startPage;
      second.drafts.clear(box);
      yield* TestClock.adjust("10 seconds");
      expect(yield* second.drafts.kept(box)).toEqual(nothingUnsent);

      second.drafts.clear(box);

      yield* second.leave;
      yield* release;
      yield* untilKept(["Kept"]);
      const { drafts, leave } = yield* loadPage;
      expect(yield* drafts.kept(box)).toEqual(nothingUnsent);
      yield* untilKept([]);
      yield* leave;
    }),
  );

  it.effect(
    "is held in memory, and by the journal for the next page, while the database is off",
    () =>
      Effect.gen(function* () {
        const first = yield* loadPage;
        first.drafts.keep(box, words("Sent"));
        yield* passWriteDelay;
        yield* untilKept(["Sent"]);
        yield* first.leave;
        databaseIsOff();
        const second = yield* loadPage;

        second.drafts.clear(box);
        second.drafts.keep(boxOf("another"), words("Typed"));
        yield* passWriteDelay;

        expect(yield* second.drafts.kept(boxOf("another"))).toEqual(words("Typed"));
        yield* hidePage;
        yield* second.leave;
        vi.restoreAllMocks();
        const { drafts, leave } = yield* loadPage;
        expect(yield* drafts.kept(box)).toEqual(nothingUnsent);
        expect(yield* drafts.kept(boxOf("another"))).toEqual(words("Typed"));
        yield* leave;
      }),
  );
});
