import { Clock, Context, Deferred, Effect, Layer, Queue } from "effect";

import type { HostId, ListUpdate } from "../../shapes.ts";
import { sessionKey } from "../held.ts";
import { makeDatabase } from "./database.ts";
import { draftKey, nothingUnsent, orNull, sameDraft } from "./draft.ts";
import type { DraftChange, DraftRef, UnsentDraft } from "./draft.ts";
import { makeJournal, replayed } from "./journal.ts";

const writtenAfter = "250 millis";

/**
 * What was written and not sent, kept in the Window's own storage. Its methods that change a draft
 * are plain functions, since a page that unloads waits for nothing.
 */
export class UnsentDrafts extends Context.Service<
  UnsentDrafts,
  {
    /** The draft as it was kept, once the storage was read. */
    readonly kept: (ref: DraftRef) => Effect.Effect<UnsentDraft>;
    /** Keeps the draft as it is now, written 250 ms later; an empty one is removed. */
    readonly keep: (ref: DraftRef, draft: UnsentDraft) => void;
    /** Keeps at once what is handed back to a draft, which is `draft` with it. */
    readonly handBack: (ref: DraftRef, returned: UnsentDraft, draft: UnsentDraft) => void;
    /** Removes the draft at once, as when it is sent. */
    readonly clear: (ref: DraftRef) => void;
    /** Removes the drafts of each Session that a Host's list tells gone or no longer holds. */
    readonly followList: (hostId: HostId, update: ListUpdate) => void;
  }
>()("dm-bench/core/client/UnsentDrafts") {
  static readonly browser = Layer.effect(UnsentDrafts)(
    Effect.gen(function* () {
      const clock = yield* Clock.Clock;
      const database = makeDatabase();
      yield* Effect.addFinalizer(() => database.close);
      const journal = makeJournal(globalThis.crypto.randomUUID());
      const fromEarlierRuns = journal.ofEarlierRuns();

      const drafts = new Map<string, DraftChange>();
      const unwritten = new Map<string, DraftChange>();
      const goneSessions = new Set<string>();
      const listed = new Map<HostId, ReadonlySet<string>>();
      const loaded = yield* Deferred.make<void>();
      const writing = yield* Queue.unbounded<"soon" | "now">();
      let lastAt = 0;
      let writesFail = false;

      const nextAt = () => {
        lastAt = Math.max(clock.currentTimeMillisUnsafe(), lastAt + 1);
        return lastAt;
      };

      const change = (ref: DraftRef, draft: UnsentDraft, when: "soon" | "now"): DraftChange => {
        const changed = { ref, draft: orNull(draft), at: nextAt() };
        const key = draftKey(ref);
        drafts.set(key, changed);
        unwritten.set(key, changed);
        Queue.offerUnsafe(writing, when);
        return changed;
      };

      const clear = (ref: DraftRef) => {
        const { at } = change(ref, nothingUnsent, "now");
        journal.dropUpTo(draftKey(ref), at);
      };

      const clearWhere = (isGone: (ref: DraftRef) => boolean) => {
        for (const { draft, ref } of drafts.values()) {
          if (draft !== null && isGone(ref)) {
            clear(ref);
          }
        }
      };

      const isUnlisted = (ref: DraftRef) =>
        listed.get(ref.hostId)?.has(ref.sessionId) === false || goneSessions.has(sessionKey(ref));

      const dropStaleEntries = (replaying: ReadonlyMap<string, DraftChange>) => {
        for (const { at, ref } of fromEarlierRuns) {
          if (!replaying.has(draftKey(ref))) {
            journal.dropUpTo(draftKey(ref), at);
          }
        }
      };

      const holdUnlessChangedHere = (key: string, kept: DraftChange, isWritten: boolean) => {
        lastAt = Math.max(lastAt, kept.at);
        if (unwritten.has(key)) {
          return;
        }
        drafts.set(key, kept);
        if (!isWritten) {
          unwritten.set(key, kept);
        }
      };

      const load = database.read.pipe(
        Effect.tap((read) =>
          Effect.sync(() => {
            const stored = new Map(read.map((one) => [draftKey(one.ref), one]));
            const replaying = replayed(stored, fromEarlierRuns);
            dropStaleEntries(replaying);
            for (const [key, kept] of new Map([...stored, ...replaying])) {
              holdUnlessChangedHere(key, kept, !replaying.has(key));
            }
            clearWhere(isUnlisted);
          }),
        ),
        Effect.ignore({ log: "Warn", message: "The unsent text kept earlier could not be read" }),
        Effect.map(() => [...unwritten]),
        Effect.tap(Deferred.succeed(loaded, undefined)),
      );

      const write = (changes: ReadonlyArray<readonly [string, DraftChange]>) =>
        changes.length === 0
          ? Effect.void
          : database.write(changes.map(([, one]) => one)).pipe(
              Effect.matchEffect({
                onSuccess: () =>
                  Effect.sync(() => {
                    writesFail = false;
                    for (const [key, one] of changes) {
                      if (unwritten.get(key) === one) {
                        unwritten.delete(key);
                      }
                      journal.dropUpTo(key, one.at);
                    }
                  }),
                onFailure: (error) => {
                  const toldBefore = writesFail;
                  writesFail = true;
                  return toldBefore
                    ? Effect.void
                    : Effect.logWarning("Unsent text could not be written", error);
                },
              }),
            );

      const askedNow = Queue.take(writing).pipe(Effect.repeat({ until: (when) => when === "now" }));
      const writeWhenAsked = Effect.gen(function* () {
        if ((yield* Queue.take(writing)) === "soon") {
          yield* Effect.timeoutOption(askedNow, writtenAfter);
        }
        yield* write([...unwritten]);
      });
      yield* load.pipe(
        Effect.flatMap(write),
        Effect.andThen(Effect.forever(writeWhenAsked)),
        Effect.forkScoped,
      );

      const leaving = () => {
        journal.hold([...unwritten.values()]);
        Queue.offerUnsafe(writing, "now");
      };
      const hiding = () => {
        if (globalThis.document.visibilityState === "hidden") {
          leaving();
        }
      };
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          globalThis.addEventListener("pagehide", leaving);
          globalThis.addEventListener("beforeunload", leaving);
          globalThis.document.addEventListener("visibilitychange", hiding);
        }),
        () =>
          Effect.sync(() => {
            globalThis.removeEventListener("pagehide", leaving);
            globalThis.removeEventListener("beforeunload", leaving);
            globalThis.document.removeEventListener("visibilitychange", hiding);
          }),
      );

      return {
        kept: (ref) =>
          Effect.map(
            Deferred.await(loaded),
            () => drafts.get(draftKey(ref))?.draft ?? nothingUnsent,
          ),
        keep: (ref, draft) => {
          const before = drafts.get(draftKey(ref))?.draft ?? nothingUnsent;
          const unchanged = Deferred.isDoneUnsafe(loaded) && sameDraft(before, draft);
          if (!unchanged && !goneSessions.has(sessionKey(ref))) {
            change(ref, draft, "soon");
          }
        },
        handBack: (ref, returned, draft) => {
          if (!goneSessions.has(sessionKey(ref))) {
            const { at } = change(ref, draft, "now");
            journal.add(ref, returned, at);
          }
        },
        clear,
        followList: (hostId, update) => {
          if (update._tag === "SessionGone") {
            const gone = { hostId, sessionId: update.sessionId };
            goneSessions.add(sessionKey(gone));
            clearWhere((ref) => sessionKey(ref) === sessionKey(gone));
          } else if (update._tag === "WholeList") {
            const sessions = update.projects.flatMap((project) => project.sessions);
            listed.set(hostId, new Set(sessions.map(({ id }) => id)));
            clearWhere(isUnlisted);
          }
        },
      };
    }),
  );
}
