const settled = <A>(request: IDBRequest<A>) =>
  new Promise<A>((resolve, reject) => {
    request.addEventListener("success", () => resolve(request.result));
    request.addEventListener("error", () => reject(request.error));
  });

/**
 * What the Window's database, which its page shares with the tests' own, holds of the Session's
 * unsent text, each record as JSON.
 */
export const unsentRecordsOf = async (sessionId: string): Promise<ReadonlyArray<string>> => {
  const database = await settled(indexedDB.open("dm-bench-unsent"));
  try {
    const drafts = database.transaction("drafts").objectStore("drafts");
    const records: ReadonlyArray<unknown> = await settled(drafts.getAll());
    return records.flatMap((record) => {
      const written = JSON.stringify(record);
      return written.includes(sessionId) ? [written] : [];
    });
  } finally {
    database.close();
  }
};

/** The ids of the images kept with the Session's unsent text. */
export const unsentImagesOf = async (sessionId: string): Promise<ReadonlyArray<string>> =>
  (await unsentRecordsOf(sessionId)).flatMap((record) =>
    [...record.matchAll(/"id":"(?<id>[0-9a-f-]{36})"/gu)].map((found) => found[1] ?? ""),
  );
