import { shellChannelName } from "@dm-bench/core/client";
import { accessHeader, hostHttpOrigin, imagesPath, StoredImage } from "@dm-bench/core/shapes";
import { KeptDraft, unsentStorage } from "@dm-bench/core/test-unsent";
import { text } from "@dm-bench/core/texts";
import { recordedImages } from "@dm-bench/host-program/test-modules";
import { Schema } from "effect";
import type { Page } from "playwright";

import { limited } from "./limits.ts";

const imageName = "circle.png";
const callLimitMillis = 10_000;

type Until = (done: () => Promise<boolean>) => Promise<void>;

const readAddress = Schema.decodeUnknownSync(
  Schema.Struct({ access: Schema.String, url: Schema.String }),
);
const readStoredImage = Schema.decodeUnknownSync(Schema.fromJsonString(StoredImage));
const readKept = Schema.decodeUnknownSync(Schema.Array(KeptDraft));
const toStored = Schema.encodeSync(KeptDraft);
const readWidth = Schema.decodeUnknownSync(Schema.Finite);
const readJournal = Schema.decodeUnknownSync(Schema.NullOr(Schema.String));

const messageBox = (window: Page) =>
  window.getByRole("textbox", { name: text("session.messageBox") });

const storeAnImage = async (window: Page): Promise<StoredImage> => {
  const { access, url } = readAddress(
    await limited(window.evaluate<unknown>(`${shellChannelName}.hostAddress()`), callLimitMillis),
  );
  const [image] = recordedImages("image-described");
  if (image === undefined) {
    throw new Error("the recording holds no image");
  }
  const answer = await window.request.post(`${hostHttpOrigin(url)}${imagesPath}`, {
    headers: { [accessHeader]: access, "content-type": "application/octet-stream" },
    data: Buffer.from(image.base64, "base64"),
    timeout: callLimitMillis,
  });
  if (answer.status() !== 201) {
    throw new Error(`the Host answered ${answer.status()} to an image`);
  }
  return readStoredImage(await limited(answer.text(), callLimitMillis));
};

type Asked =
  | { readonly op: "read" }
  | { readonly op: "write"; readonly key: ReadonlyArray<string>; readonly record: unknown };

const draftsAfter = async (window: Page, request: Asked): Promise<ReadonlyArray<KeptDraft>> =>
  readKept(
    await limited(
      window.evaluate<unknown, { asked: Asked; storage: typeof unsentStorage }>(
        ({ asked, storage }) =>
          new Promise((resolve, reject) => {
            const opening = indexedDB.open(storage.database);
            opening.addEventListener("error", () => reject(opening.error));
            opening.addEventListener("success", () => {
              const database = opening.result;
              let transaction: IDBTransaction | undefined;
              try {
                const asking = database.transaction(
                  storage.drafts,
                  asked.op === "read" ? "readonly" : "readwrite",
                );
                transaction = asking;
                asking.addEventListener("abort", () => reject(asking.error));
                const drafts = asking.objectStore(storage.drafts);
                if (asked.op === "write") {
                  drafts.put(asked.record, [...asked.key]);
                }
                const reading = drafts.getAll();
                asking.addEventListener("complete", () => resolve(reading.result));
              } catch (error) {
                reject(error);
                transaction?.abort();
              } finally {
                database.close();
              }
            });
          }),
        { asked: request, storage: unsentStorage },
      ),
      callLimitMillis,
    ),
  );

const writeKept = async (window: Page, kept: KeptDraft): Promise<void> => {
  const { draft, hostId, sessionId } = kept.ref;
  await draftsAfter(window, {
    op: "write",
    key: [hostId, sessionId, draft],
    record: toStored(kept),
  });
};

/**
 * Leaves the text in the Session's message box with an image stored on the Host, both in the
 * Window's database. The app under test has no Harness, so its message box takes no image itself.
 */
export const leaveUnsent = async (
  window: Page,
  sessionId: string,
  words: string,
  until: Until,
): Promise<void> => {
  const image = await storeAnImage(window);
  await messageBox(window).fill(words, { timeout: callLimitMillis });
  await until(async () => {
    const kept = (await draftsAfter(window, { op: "read" })).find(
      ({ draft, ref }) => ref.sessionId === sessionId && draft.text === words,
    );
    if (kept === undefined) {
      return false;
    }
    await writeKept(window, {
      ...kept,
      draft: { text: words, images: [{ image, name: imageName }] },
    });
    return true;
  });
};

/**
 * Leaves the text in the empty message box shown, in the Window's database and not in the journal,
 * and gives the Session it is kept for.
 */
export const leaveInDatabaseAlone = async (
  window: Page,
  words: string,
  until: Until,
): Promise<string> => {
  await until(async () => (await messageBox(window).inputValue()) === "");
  await messageBox(window).fill(words, { timeout: callLimitMillis });
  let keptFor: string | undefined;
  await until(async () => {
    keptFor = (await draftsAfter(window, { op: "read" })).find(({ draft }) => draft.text === words)
      ?.ref.sessionId;
    const journal = readJournal(
      await window.evaluate<unknown, string>(
        (item) => localStorage.getItem(item),
        unsentStorage.journal,
      ),
    );
    return keptFor !== undefined && journal === null;
  });
  if (keptFor === undefined) {
    throw new Error("the text was kept for no Session");
  }
  return keptFor;
};

/** Types text that the page's database refuses, so that only the journal can keep it. */
export const typeForTheJournal = async (window: Page, words: string): Promise<void> => {
  await limited(
    window.evaluate(() => {
      IDBObjectStore.prototype.put = () => {
        throw new DOMException("The launch test refuses this write.", "QuotaExceededError");
      };
    }),
    callLimitMillis,
  );
  await messageBox(window).fill(words, { timeout: callLimitMillis });
};

export const showsText = async (window: Page, words: string): Promise<boolean> =>
  (await messageBox(window).count()) === 1 && (await messageBox(window).inputValue()) === words;

/** Whether the message box holds the text, and the image as the Host has it. */
export const showsUnsent = async (window: Page, words: string): Promise<boolean> => {
  const picture = window.locator(`img[alt="${imageName}"]`);
  return (
    (await showsText(window, words)) &&
    (await picture.count()) === 1 &&
    readWidth(await picture.evaluate((image: HTMLImageElement) => image.naturalWidth)) > 0
  );
};
