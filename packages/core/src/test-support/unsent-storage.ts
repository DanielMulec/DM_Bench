import { Schema } from "effect";

import { DraftRef, UnsentDraft } from "../client/unsent/draft.ts";

export { UnsentDrafts } from "../client/unsent/drafts.ts";

export const unsentStorage = {
  database: "dm-bench-unsent",
  drafts: "drafts",
  removals: "removals",
  journal: "dm-bench/unsent-journal",
} as const;

export const KeptDraft = Schema.Struct({ ref: DraftRef, draft: UnsentDraft, at: Schema.Finite });
export type KeptDraft = typeof KeptDraft.Type;

const readKeptAndNothingMore = Schema.decodeUnknownSync(Schema.Array(KeptDraft), {
  onExcessProperty: "error",
});

export const settled = <A>(request: IDBRequest<A>): Promise<A> => {
  const { promise, reject, resolve } = Promise.withResolvers<A>();
  request.addEventListener("success", () => resolve(request.result));
  request.addEventListener("error", () => reject(request.error));
  return promise;
};

const recordsIn = async (store: string): Promise<ReadonlyArray<unknown>> => {
  const database = await settled(indexedDB.open(unsentStorage.database));
  try {
    return await settled<Array<unknown>>(database.transaction(store).objectStore(store).getAll());
  } finally {
    database.close();
  }
};

/** Every draft the Window's database holds; one that holds more, such as an image's bytes, throws. */
export const draftsKept = async (): Promise<ReadonlyArray<KeptDraft>> =>
  readKeptAndNothingMore(await recordsIn(unsentStorage.drafts));

export const removalsKept = async (): Promise<number> =>
  (await recordsIn(unsentStorage.removals)).length;

export const draftsKeptOf = async (sessionId: string): Promise<ReadonlyArray<KeptDraft>> =>
  (await draftsKept()).filter(({ ref }) => ref.sessionId === sessionId);

export const imagesKeptOf = async (sessionId: string): Promise<ReadonlyArray<string>> =>
  (await draftsKeptOf(sessionId)).flatMap(({ draft }) => draft.images.map(({ image }) => image.id));

const holdLimitMillis = 10_000;

/**
 * Has every other use of the database wait, with a transaction of its own that stays open until
 * what it gives back is called; that throws when the hold had ended at its limit before.
 */
export const holdDatabase = async (): Promise<() => Promise<void>> => {
  const database = await settled(indexedDB.open(unsentStorage.database));
  const transaction = database.transaction(
    [unsentStorage.drafts, unsentStorage.removals],
    "readwrite",
  );
  const ended = Promise.withResolvers<void>();
  transaction.addEventListener("complete", () => ended.resolve());
  transaction.addEventListener("abort", () => ended.reject(transaction.error));
  const drafts = transaction.objectStore(unsentStorage.drafts);
  const deadline = performance.now() + holdLimitMillis;
  let state: "held" | "released" | "expired" = "held";
  const keepOpen = () => {
    if (state === "held" && performance.now() > deadline) {
      state = "expired";
      database.close();
    }
    if (state === "held") {
      drafts.count().addEventListener("success", keepOpen);
    }
  };
  keepOpen();
  return async () => {
    if (state === "expired") {
      throw new Error("The hold of the database ended at its limit.");
    }
    state = "released";
    await ended.promise;
    database.close();
  };
};
