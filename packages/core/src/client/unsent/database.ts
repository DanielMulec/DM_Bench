import { Effect, Option, Schema } from "effect";
import type { Cause } from "effect";

import { DraftRef, UnsentDraft } from "./draft.ts";
import type { DraftChange } from "./draft.ts";

const databaseName = "dm-bench-unsent";
const draftStore = "drafts";
const removalStore = "removals";

const Kept = Schema.Struct({ ref: DraftRef, draft: UnsentDraft, at: Schema.Finite });
const readKept = Schema.decodeUnknownOption(Kept);
const toStored = Schema.encodeSync(Kept);
const Removal = Schema.Struct({ ref: DraftRef, at: Schema.Finite });
const readRemoval = Schema.decodeUnknownOption(Removal);
const toStoredRemoval = Schema.encodeSync(Removal);

const keyOf = ({ draft, hostId, sessionId }: DraftRef): IDBValidKey => [hostId, sessionId, draft];

const settled = <A>(request: IDBRequest<A>): Promise<A> => {
  const { promise, reject, resolve } = Promise.withResolvers<A>();
  request.addEventListener("success", () => resolve(request.result));
  request.addEventListener("error", () => reject(request.error));
  return promise;
};

const committed = (transaction: IDBTransaction): Promise<void> => {
  const { promise, reject, resolve } = Promise.withResolvers<void>();
  transaction.addEventListener("complete", () => resolve());
  transaction.addEventListener("abort", () => reject(transaction.error));
  return promise;
};

export interface Database {
  /** Every draft kept, and every removal not forgotten; a record that is neither is left out. */
  readonly read: Effect.Effect<ReadonlyArray<DraftChange>, Cause.UnknownError>;
  /**
   * Writes each changed draft and removes each that nothing is left of, all or none. Of a removed
   * draft it keeps when that was, which tells an older entry of the journal from a newer one.
   */
  readonly write: (changes: ReadonlyArray<DraftChange>) => Effect.Effect<void, Cause.UnknownError>;
  /** Forgets that the drafts were removed, once no entry of the journal can be older. */
  readonly forgetRemovals: (
    refs: ReadonlyArray<DraftRef>,
  ) => Effect.Effect<void, Cause.UnknownError>;
  readonly close: Effect.Effect<void>;
}

interface Stores {
  readonly drafts: IDBObjectStore;
  readonly removals: IDBObjectStore;
}

const storesOf = (transaction: IDBTransaction): Stores => ({
  drafts: transaction.objectStore(draftStore),
  removals: transaction.objectStore(removalStore),
});

/** The Window's own database of drafts, in the browser's IndexedDB; opened at its first use. */
export const makeDatabase = (): Database => {
  let opened: IDBDatabase | undefined;
  const open = async (): Promise<IDBDatabase> => {
    if (opened !== undefined) {
      return opened;
    }
    const request = globalThis.indexedDB.open(databaseName, 1);
    request.addEventListener("upgradeneeded", () => {
      request.result.createObjectStore(draftStore);
      request.result.createObjectStore(removalStore);
    });
    const database = await settled(request);
    const forget = () => {
      opened = undefined;
    };
    database.addEventListener("close", forget);
    database.addEventListener("versionchange", () => {
      forget();
      database.close();
    });
    opened = database;
    return database;
  };
  const change = (apply: (stores: Stores) => void) =>
    Effect.tryPromise(async () => {
      const database = await open();
      const transaction = database.transaction([draftStore, removalStore], "readwrite");
      const done = committed(transaction);
      try {
        apply(storesOf(transaction));
      } catch (error) {
        transaction.abort();
        await Promise.allSettled([done]);
        throw error;
      }
      transaction.commit();
      await done;
    });
  return {
    read: Effect.tryPromise(async (): Promise<ReadonlyArray<DraftChange>> => {
      const database = await open();
      const { drafts, removals } = storesOf(
        database.transaction([draftStore, removalStore], "readonly"),
      );
      const [kept, removed]: ReadonlyArray<ReadonlyArray<unknown>> = await Promise.all([
        settled(drafts.getAll()),
        settled(removals.getAll()),
      ]);
      return [
        ...(kept ?? []).flatMap((record) => Option.toArray(readKept(record))),
        ...(removed ?? [])
          .flatMap((record) => Option.toArray(readRemoval(record)))
          .map((removal) => ({ ...removal, draft: null })),
      ];
    }),
    write: (changes) =>
      change(({ drafts, removals }) => {
        for (const { at, draft, ref } of changes) {
          if (draft === null) {
            drafts.delete(keyOf(ref));
            removals.put(toStoredRemoval({ ref, at }), keyOf(ref));
          } else {
            drafts.put(toStored({ ref, draft, at }), keyOf(ref));
            removals.delete(keyOf(ref));
          }
        }
      }),
    forgetRemovals: (refs) =>
      change(({ removals }) => {
        for (const ref of refs) {
          removals.delete(keyOf(ref));
        }
      }),
    close: Effect.sync(() => opened?.close()),
  };
};
