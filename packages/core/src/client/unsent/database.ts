import { Effect, Option, Schema } from "effect";
import type { Cause } from "effect";

import { DraftRef, UnsentDraft } from "./draft.ts";
import type { DraftChange } from "./draft.ts";

const databaseName = "dm-bench-unsent";
const storeName = "drafts";

const Kept = Schema.Struct({ ref: DraftRef, draft: UnsentDraft, at: Schema.Finite });
const readKept = Schema.decodeUnknownOption(Kept);
const toStored = Schema.encodeSync(Kept);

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
  /** Every draft kept; a record that is no draft is left out. */
  readonly read: Effect.Effect<ReadonlyArray<DraftChange>, Cause.UnknownError>;
  /** Writes each changed draft and removes each that nothing is left of, all or none. */
  readonly write: (changes: ReadonlyArray<DraftChange>) => Effect.Effect<void, Cause.UnknownError>;
  readonly close: Effect.Effect<void>;
}

/** The Window's own database of drafts, in the browser's IndexedDB; opened at its first use. */
export const makeDatabase = (): Database => {
  let opened: IDBDatabase | undefined;
  const open = async (): Promise<IDBDatabase> => {
    if (opened !== undefined) {
      return opened;
    }
    const request = globalThis.indexedDB.open(databaseName, 1);
    request.addEventListener("upgradeneeded", () => {
      request.result.createObjectStore(storeName);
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
  return {
    read: Effect.tryPromise(async (): Promise<ReadonlyArray<DraftChange>> => {
      const database = await open();
      const records: ReadonlyArray<unknown> = await settled(
        database.transaction(storeName, "readonly").objectStore(storeName).getAll(),
      );
      return records.flatMap((record) => Option.toArray(readKept(record)));
    }),
    write: (changes: ReadonlyArray<DraftChange>) =>
      Effect.tryPromise(async () => {
        const database = await open();
        const transaction = database.transaction(storeName, "readwrite");
        const done = committed(transaction);
        const drafts = transaction.objectStore(storeName);
        for (const { at, draft, ref } of changes) {
          if (draft === null) {
            drafts.delete(keyOf(ref));
          } else {
            drafts.put(toStored({ ref, draft, at }), keyOf(ref));
          }
        }
        transaction.commit();
        await done;
      }),
    close: Effect.sync(() => opened?.close()),
  };
};
