import { shellChannelName } from "@dm-bench/core/client";
import { accessHeader, hostHttpOrigin, imagesPath } from "@dm-bench/core/shapes";
import { text } from "@dm-bench/core/texts";
import { recordedImages } from "@dm-bench/host-program/test-modules";
import type { Page } from "playwright";

const imageName = "circle.png";
const databaseName = "dm-bench-unsent";
const storeName = "drafts";

const messageBox = (window: Page) =>
  window.getByRole("textbox", { name: text("session.messageBox") });

const storeAnImage = async (window: Page): Promise<string> => {
  const { access, url } = await window.evaluate<{ readonly access: string; readonly url: string }>(
    `${shellChannelName}.hostAddress()`,
  );
  const [image] = recordedImages("image-described");
  if (image === undefined) {
    throw new Error("the recording holds no image");
  }
  const answer = await window.request.post(`${hostHttpOrigin(url)}${imagesPath}`, {
    headers: { [accessHeader]: access, "content-type": "application/octet-stream" },
    data: Buffer.from(image.base64, "base64"),
  });
  if (answer.status() !== 201) {
    throw new Error(`the Host answered ${answer.status()} to an image`);
  }
  return answer.text();
};

const addToKeptDraft = (
  window: Page,
  added: {
    readonly sessionId: string;
    readonly storedImage: string;
    readonly words: string;
    readonly name: string;
  },
): Promise<boolean> =>
  window.evaluate(
    async ({ databaseName, name, sessionId, storeName, storedImage, words }) => {
      // oxlint-disable-next-line unicorn/consistent-function-scoping -- the page is sent this function alone (https://playwright.dev/docs/evaluating)
      const settled = <A>(request: IDBRequest<A>) =>
        new Promise<A>((resolve, reject) => {
          request.addEventListener("success", () => resolve(request.result));
          request.addEventListener("error", () => reject(request.error));
        });
      const database = await settled(indexedDB.open(databaseName));
      try {
        const drafts = database.transaction(storeName, "readwrite").objectStore(storeName);
        const key = (await settled(drafts.getAllKeys())).find(
          (one) => Array.isArray(one) && one.includes(sessionId),
        );
        if (key === undefined) {
          return false;
        }
        const image: unknown = JSON.parse(storedImage);
        const kept: unknown = await settled(drafts.get(key));
        const draft = { text: words, images: [{ image, name }] };
        await settled(drafts.put(Object.assign(Object(kept), { draft }), key));
        return true;
      } finally {
        database.close();
      }
    },
    { databaseName, storeName, ...added },
  );

/**
 * Leaves the text in the Session's message box with an image stored on the Host, both in the
 * Window's database. The app under test has no Harness, so its message box takes no image itself.
 */
export const leaveUnsent = async (
  window: Page,
  sessionId: string,
  words: string,
  until: (done: () => Promise<boolean>) => Promise<void>,
): Promise<void> => {
  const storedImage = await storeAnImage(window);
  await messageBox(window).fill(words);
  await until(() => addToKeptDraft(window, { sessionId, storedImage, words, name: imageName }));
};

/** Types text that the page's database refuses, so that only the journal can keep it. */
export const typeForTheJournal = async (window: Page, words: string): Promise<void> => {
  await window.evaluate(() => {
    IDBObjectStore.prototype.put = () => {
      throw new DOMException("The launch test refuses this write.", "QuotaExceededError");
    };
  });
  await messageBox(window).fill(words);
};

/** Whether the message box holds the text, and the image as the Host has it. */
export const showsUnsent = async (window: Page, words: string): Promise<boolean> => {
  const picture = window.locator(`img[alt="${imageName}"]`);
  return (
    (await messageBox(window).count()) === 1 &&
    (await messageBox(window).inputValue()) === words &&
    (await picture.count()) === 1 &&
    (await picture.evaluate((image: HTMLImageElement) => image.naturalWidth)) > 0
  );
};
