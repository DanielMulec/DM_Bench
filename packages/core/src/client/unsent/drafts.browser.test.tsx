/**
 * What the Window keeps of unsent text, in the IndexedDB and `localStorage` of real Chromium, on a
 * clock the test moves. Each run is one load of the page.
 */
import { it } from "@effect/vitest";
import { Effect, Exit, Layer, Schema, Scope } from "effect";
import { TestClock } from "effect/testing";
import { afterEach, describe, expect, vi } from "vite-plus/test";

import { HostId, ImageId, SessionGone, SessionId, StoredImage, WholeList } from "../../shapes.ts";
import { DraftRef, messageBoxDraft, nothingUnsent, UnsentDraft } from "./draft.ts";
import { UnsentDrafts } from "./drafts.ts";
import { journalLimits } from "./journal.ts";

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

const settled = <A,>(request: IDBRequest<A>) =>
  new Promise<A>((resolve, reject) => {
    request.addEventListener("success", () => resolve(request.result));
    request.addEventListener("error", () => reject(request.error));
  });

const recordsKept = async (): Promise<ReadonlyArray<unknown>> => {
  const database = await settled(indexedDB.open("dm-bench-unsent"));
  try {
    const records: ReadonlyArray<unknown> = await settled(
      database.transaction("drafts").objectStore("drafts").getAll(),
    );
    return records;
  } finally {
    database.close();
  }
};

const readRecord = Schema.decodeUnknownSync(Schema.Struct({ draft: UnsentDraft }));

const textsKept = async () => (await recordsKept()).map((record) => readRecord(record).draft.text);

const untilKept = (texts: ReadonlyArray<string>) =>
  Effect.promise(() => expect.poll(textsKept).toEqual(texts));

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

const journalText = () => localStorage.getItem("dm-bench/unsent-journal") ?? "[]";
const journalEntries = () => readJournal(journalText());
const sessionsInJournal = () => journalEntries().map(({ ref }) => ref.sessionId);

/** Loads the page's store anew and waits until what was kept is read; `leave` ends that run. */
const loadPage = Effect.gen(function* () {
  const scope = yield* Scope.make();
  const context = yield* Layer.buildWithScope(UnsentDrafts.browser, scope);
  const drafts = yield* Effect.provide(UnsentDrafts, context);
  yield* drafts.kept(box);
  return { drafts, leave: Scope.close(scope, Exit.void) };
});

const hidePage = Effect.sync(() => globalThis.dispatchEvent(new PageTransitionEvent("pagehide")));

const inAWhile = TestClock.adjust("250 millis");

/** Has the page's database refuse every use, as a browser whose storage is turned off. */
const databaseBreaks = () =>
  vi.spyOn(indexedDB, "open").mockImplementation(() => {
    throw new DOMException("The storage is turned off.", "SecurityError");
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
      expect(yield* Effect.promise(recordsKept)).toEqual([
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
      yield* inAWhile.pipe(
        Effect.andThen(Effect.promise(textsKept)),
        Effect.repeat({ until: (texts) => texts.length === 0, times: 50 }),
      );
      expect(yield* Effect.promise(textsKept)).toEqual([]);
      yield* leave;
    }),
  );

  it.effect("is there at the next load, for each Session its own", () =>
    Effect.gen(function* () {
      const first = yield* loadPage;
      first.drafts.keep(box, { text: "Here", images: [image] });
      first.drafts.keep(boxOf("another"), words("There"));
      yield* inAWhile;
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
      databaseBreaks();
      first.drafts.keep(box, words("The last words"));
      yield* hidePage;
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
      yield* inAWhile;
      yield* untilKept(["Sent"]);
      first.drafts.clear(box);
      yield* untilKept([]);
      databaseBreaks();

      first.drafts.handBack(box, words("Sent"), words("Sent"));

      expect(journalEntries()).toHaveLength(1);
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
      yield* inAWhile;
      yield* untilKept(["Sent"]);
      databaseBreaks();
      first.drafts.clear(box);
      yield* hidePage;
      yield* first.leave;
      vi.restoreAllMocks();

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
      yield* inAWhile;
      yield* untilKept(sessions.map(() => "From the record"));
      yield* first.leave;
      localStorage.setItem(
        "dm-bench/unsent-journal",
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
      databaseBreaks();
      drafts.keep(boxOf("large"), words("l".repeat(150_000)));
      drafts.keep(boxOf("medium"), words("m".repeat(140_000)));
      drafts.keep(boxOf("small"), words("s".repeat(100_000)));
      drafts.clear(boxOf("sent"));

      yield* hidePage;

      expect(sessionsInJournal()).toEqual(["sent", "small", "medium"]);
      expect(journalText().length).toBeLessThanOrEqual(journalLimits.whole);
      expect(journalLimits.whole).toBe(256_000);
      yield* leave;
    }),
  );

  it.effect("leaves out of the journal what passes 800,000 characters of additions", () =>
    Effect.gen(function* () {
      const { drafts, leave } = yield* loadPage;
      databaseBreaks();
      const returned = words("r".repeat(300_000));

      for (const session of ["first", "second", "third"]) {
        drafts.handBack(boxOf(session), returned, returned);
      }

      expect(sessionsInJournal()).toEqual(["first", "second"]);
      expect(journalText().length).toBeLessThanOrEqual(journalLimits.additions);
      expect(journalLimits.additions).toBe(800_000);
      yield* leave;
    }),
  );

  it.effect("keeps and removes a second draft of a Session without the first", () =>
    Effect.gen(function* () {
      const second: DraftRef = { ...box, draft: "a-second-one" };
      const first = yield* loadPage;
      first.drafts.keep(box, words("Unsent"));
      first.drafts.keep(second, words("Being edited"));
      yield* inAWhile;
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

  it.effect("goes with its Session, once the list tells that one gone or no longer holds it", () =>
    Effect.gen(function* () {
      const elsewhere: DraftRef = { ...box, hostId: HostId.make("another-host") };
      const first = yield* loadPage;
      first.drafts.keep(box, words("Of the deleted Session"));
      first.drafts.keep({ ...box, draft: "a-second-one" }, words("Of the deleted Session too"));
      first.drafts.keep(boxOf("not-listed"), words("Of one deleted while the page was gone"));
      first.drafts.keep(elsewhere, words("Of another Host"));
      yield* inAWhile;
      yield* Effect.promise(() => expect.poll(textsKept).toHaveLength(4));

      first.drafts.followList(hostId, SessionGone.make({ sessionId }));
      yield* Effect.promise(() => expect.poll(textsKept).toHaveLength(2));
      first.drafts.keep(box, words("Late"));
      first.drafts.handBack(box, words("Later"), words("Later"));
      yield* inAWhile;
      yield* first.leave;

      const { drafts, leave } = yield* loadPage;
      drafts.followList(hostId, WholeList.make({ projects: [] }));

      yield* untilKept(["Of another Host"]);
      yield* leave;
    }),
  );

  it.effect("is held in memory alone while the database can be neither read nor written", () =>
    Effect.gen(function* () {
      databaseBreaks();
      const { drafts, leave } = yield* loadPage;

      drafts.keep(box, words("In memory"));
      yield* inAWhile;

      expect(yield* drafts.kept(box)).toEqual(words("In memory"));
      yield* leave;
    }),
  );
});
