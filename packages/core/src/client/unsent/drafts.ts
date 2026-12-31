import { Clock, Context, Deferred, Effect, Layer, Queue } from "effect";

import type { HostId, ListUpdate } from "../../shapes.ts";
import type { SessionRef } from "../held.ts";
import { makeDatabase } from "./database.ts";
import {
  draftAfter,
  draftKey,
  fieldsAfter,
  nothingUnsent,
  sameDraft,
  withHandedBack,
} from "./draft.ts";
import type { DraftChange, DraftEdit, DraftFields, DraftRef, UnsentDraft } from "./draft.ts";
import { makeJournal, replayed } from "./journal.ts";
import { makeListedSessions } from "./listed-sessions.ts";

const writtenAfter = "250 millis";
const readWithin = "10 seconds";

/**
 * What was written and not sent, kept in the Window's own storage. Its methods that change a draft
 * are plain functions, since a page that unloads waits for nothing.
 */
export class UnsentDrafts extends Context.Service<
  UnsentDrafts,
  {
    /**
     * The draft as it was kept, once the storage was read. When that fails there is none, and what
     * is written from then on is held in memory alone, for as long as the page lives.
     */
    readonly kept: (ref: DraftRef) => Effect.Effect<UnsentDraft>;
    /** The names of the Session's drafts, as `kept` has them, that something is left of. */
    readonly draftsOf: (ref: SessionRef) => Effect.Effect<ReadonlyArray<string>>;
    /**
     * Keeps the fields of the draft as they are now, written 250 ms later, and leaves its others
     * as they were kept; a draft with nothing left is removed.
     */
    readonly keep: (ref: DraftRef, fields: DraftFields) => void;
    /** Keeps at once what is handed back to a draft, after what the draft holds. */
    readonly handBack: (ref: DraftRef, returned: UnsentDraft) => void;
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
      const log = Effect.runForkWith(yield* Effect.context<never>());
      let journalFails = false;
      const journal = makeJournal(globalThis.crypto.randomUUID(), (error) => {
        if (!journalFails) {
          journalFails = true;
          log(Effect.logWarning("The journal of unsent text could not be used", error));
        }
      });
      const fromEarlierRuns = journal.ofEarlierRuns();
      let lastAt = journal.latest();

      const sessions = makeListedSessions();
      const drafts = new Map<string, DraftChange>();
      const unwritten = new Map<string, DraftChange>();
      const editsOnUnread = new Map<string, DraftEdit>();
      const loaded = yield* Deferred.make<void>();
      const writing = yield* Queue.unbounded<"soon" | "now">();
      let phase: "reading" | "hydrated" | "memoryOnly" = "reading";
      let writesFail = false;

      const nextAt = () => {
        lastAt = Math.max(clock.currentTimeMillisUnsafe(), lastAt + 1);
        return lastAt;
      };

      const apply = (ref: DraftRef, fields: DraftFields | null): DraftEdit => {
        const key = draftKey(ref);
        const at = nextAt();
        if (phase !== "hydrated") {
          const edit = { ref, at, draft: fieldsAfter(editsOnUnread.get(key)?.draft, fields) };
          editsOnUnread.set(key, edit);
          return edit;
        }
        const changed = { ref, at, draft: draftAfter(drafts.get(key)?.draft, fields) };
        drafts.set(key, changed);
        unwritten.set(key, changed);
        return changed;
      };

      const remove = (ref: DraftRef) => {
        const removal = apply(ref, null);
        if (phase === "memoryOnly") {
          journal.withdraw(ref);
          return;
        }
        journal.hold([removal]);
        Queue.offerUnsafe(writing, "now");
      };

      const refsKnown = (): ReadonlyArray<DraftRef> => {
        const known =
          phase === "hydrated"
            ? [...drafts.values()]
            : [...editsOnUnread.values(), ...(fromEarlierRuns ?? [])];
        return [...new Map(known.map(({ ref }) => [draftKey(ref), ref])).values()];
      };

      const mayBeStored = (ref: DraftRef): boolean => {
        const key = draftKey(ref);
        return (
          phase !== "hydrated" || unwritten.has(key) || (drafts.get(key)?.draft ?? null) !== null
        );
      };

      const removeGone = (refs: ReadonlyArray<DraftRef>) => {
        for (const ref of refs) {
          if (sessions.isGone(ref) && mayBeStored(ref)) {
            remove(ref);
          }
        }
      };

      const hydrateAndReplayJournal = (
        read: ReadonlyArray<DraftChange>,
      ): ReadonlyArray<readonly [string, DraftChange]> => {
        const entries = fromEarlierRuns ?? [];
        const stored = new Map(read.map((one) => [draftKey(one.ref), one]));
        const replaying = replayed(stored, entries);
        journal.dropUpTo(entries.filter(({ ref }) => !replaying.has(draftKey(ref))));
        for (const [key, kept] of [...stored, ...replaying]) {
          lastAt = Math.max(lastAt, kept.at);
          drafts.set(key, kept);
        }
        for (const [key, change] of replaying) {
          unwritten.set(key, change);
        }
        phase = "hydrated";
        sessions.compare(refsKnown());
        for (const { draft, ref } of editsOnUnread.values()) {
          apply(ref, draft);
        }
        editsOnUnread.clear();
        removeGone(refsKnown());
        return [...replaying];
      };

      const forgetOldRemovals = (read: ReadonlyArray<DraftChange>) => {
        const inJournal = new Set(fromEarlierRuns?.map(({ ref }) => draftKey(ref)));
        const old = read.filter(
          ({ draft, ref }) => draft === null && !inJournal.has(draftKey(ref)),
        );
        return fromEarlierRuns === undefined || old.length === 0
          ? Effect.void
          : database
              .forgetRemovals(old.map(({ ref }) => ref))
              .pipe(Effect.ignore({ log: "Warn", message: "Old removals could not be forgotten" }));
      };

      const write = (changes: ReadonlyArray<readonly [string, DraftChange]>) =>
        Effect.suspend(() => {
          if (changes.length === 0) {
            return Effect.void;
          }
          const known = journal.reserve(Math.max(...changes.map(([, { at }]) => at)));
          if (known === undefined) {
            return Effect.void;
          }
          const reserved = changes.map(([, one]) => ({ ...one, at: Math.min(one.at, known) }));
          return database.write(reserved).pipe(
            Effect.matchEffect({
              onSuccess: () =>
                Effect.sync(() => {
                  writesFail = false;
                  for (const [key, one] of changes) {
                    if (unwritten.get(key) === one) {
                      unwritten.delete(key);
                    }
                  }
                  journal.dropUpTo(changes.map(([, one]) => one));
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
        });

      const askedNow = Queue.take(writing).pipe(Effect.repeat({ until: (when) => when === "now" }));
      const writeWhenAsked = Effect.gen(function* () {
        if ((yield* Queue.take(writing)) === "soon") {
          yield* Effect.timeoutOption(askedNow, writtenAfter);
        }
        yield* write([...unwritten]);
      });
      yield* database.read.pipe(
        Effect.timeout(readWithin),
        Effect.matchEffect({
          onSuccess: (read) =>
            Effect.sync(() => hydrateAndReplayJournal(read)).pipe(
              Effect.tap(Deferred.succeed(loaded, undefined)),
              Effect.flatMap(write),
              Effect.andThen(forgetOldRemovals(read)),
              Effect.andThen(Effect.forever(writeWhenAsked)),
            ),
          onFailure: (error) =>
            Effect.sync(() => {
              phase = "memoryOnly";
            }).pipe(
              Effect.andThen(Queue.shutdown(writing)),
              Effect.andThen(Deferred.succeed(loaded, undefined)),
              Effect.andThen(
                Effect.logWarning("The unsent text kept earlier could not be read", error),
              ),
            ),
        }),
        Effect.forkScoped,
      );

      const leaving = () => {
        if (phase === "memoryOnly") {
          return;
        }
        journal.hold([...editsOnUnread.values(), ...unwritten.values()]);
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

      const heldNow = (ref: DraftRef): DraftEdit | undefined =>
        (phase === "hydrated" ? drafts : editsOnUnread).get(draftKey(ref));

      return {
        kept: (ref) =>
          Effect.map(Deferred.await(loaded), () => ({ ...nothingUnsent, ...heldNow(ref)?.draft })),
        draftsOf: ({ hostId, sessionId }) =>
          Effect.map(Deferred.await(loaded), () =>
            [...(phase === "hydrated" ? drafts : editsOnUnread).values()].flatMap(
              ({ draft, ref }) =>
                draft !== null && ref.hostId === hostId && ref.sessionId === sessionId
                  ? [ref.draft]
                  : [],
            ),
          ),
        keep: (ref, fields) => {
          const before = drafts.get(draftKey(ref))?.draft ?? nothingUnsent;
          const unchanged =
            phase === "hydrated" &&
            fields.editedFrom === undefined &&
            sameDraft(before, { ...before, ...fields });
          if (!unchanged && !sessions.isGone(ref)) {
            apply(ref, fields);
            Queue.offerUnsafe(writing, "soon");
          }
        },
        handBack: (ref, returned) => {
          if (sessions.isGone(ref)) {
            return;
          }
          const before = heldNow(ref) ?? { ref, at: nextAt(), draft: null };
          const together = withHandedBack({ ...nothingUnsent, ...before.draft }, returned);
          if (phase === "memoryOnly") {
            apply(ref, together);
            return;
          }
          journal.hold([before]);
          journal.add(ref, returned, apply(ref, together).at);
          Queue.offerUnsafe(writing, "now");
        },
        clear: remove,
        followList: (hostId, update) => {
          const known = refsKnown().filter((ref) => !sessions.isGone(ref));
          sessions.follow(hostId, update, known);
          removeGone(known);
        },
      };
    }),
  );
}
