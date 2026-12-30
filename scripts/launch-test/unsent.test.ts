/**
 * What the launch test does when an answer it asks for is not what it takes, in real Chromium on a
 * page that has the Window's message box and its database.
 */
import { shellChannelName } from "@dm-bench/core/client";
import { imagesPath } from "@dm-bench/core/shapes";
import { KeptDraft, unsentStorage } from "@dm-bench/core/test-unsent";
import { text } from "@dm-bench/core/texts";
import { Schema } from "effect";
import { once } from "node:events";
import { createServer } from "node:http";
import { chromium } from "playwright";
import type { Browser, Page } from "playwright";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vite-plus/test";

import { pollUntilFound } from "./limits.ts";
import { leaveUnsent } from "./unsent.ts";

const words = "Unsent";
const kept = {
  ref: { hostId: "a-host", sessionId: "a-session", draft: "message-box" },
  draft: { text: words, images: [] },
  at: 1,
};
const storedImage = { id: "00000000-0000-4000-8000-000000000001", type: "image/png", size: 12 };

let imageAnswer: unknown = storedImage;
const host = createServer((request, response) => {
  const isImage = request.url === imagesPath;
  response.writeHead(isImage ? 201 : 200, {
    "content-type": isImage ? "application/json" : "text/html",
  });
  response.end(
    isImage
      ? JSON.stringify(imageAnswer)
      : `<textarea aria-label="${text("session.messageBox")}"></textarea>`,
  );
});
const hostAddress = () => {
  const address = host.address();
  if (address === null || typeof address === "string") {
    throw new Error("The test's Host has no port.");
  }
  return `127.0.0.1:${address.port}`;
};
const wholeAddress = () => ({ access: "an-access", url: `ws://${hostAddress()}/connection` });

let browser: Browser | undefined;
let page: Page | undefined;

const openPage = async (shellAnswer: unknown): Promise<Page> => {
  const opened = await browser?.newPage();
  if (opened === undefined) {
    throw new Error("The browser did not start.");
  }
  page = opened;
  await opened.goto(`http://${hostAddress()}/`);
  await opened.evaluate(
    ({ answer, channel, record, storage }) => {
      Object.assign(globalThis, { [channel]: { hostAddress: async () => answer } });
      return new Promise<void>((resolve, reject) => {
        const opening = indexedDB.open(storage.database, 1);
        opening.addEventListener("error", () => reject(opening.error));
        opening.addEventListener("upgradeneeded", () => {
          const { hostId, sessionId, draft } = record.ref;
          opening.result.createObjectStore(storage.drafts).put(record, [hostId, sessionId, draft]);
        });
        opening.addEventListener("success", () => {
          opening.result.close();
          resolve();
        });
      });
    },
    {
      answer: shellAnswer,
      channel: shellChannelName,
      record: kept,
      storage: unsentStorage,
    },
  );
  return opened;
};

const readRecords = Schema.decodeUnknownSync(Schema.Array(KeptDraft));

/** Every draft in the page's database, once that is deleted, which waits for every use to close. */
const draftsLeft = async (window: Page) =>
  readRecords(
    await window.evaluate<unknown, typeof unsentStorage>(
      (storage) =>
        new Promise((resolve, reject) => {
          const opening = indexedDB.open(storage.database);
          opening.addEventListener("error", () => reject(opening.error));
          opening.addEventListener("success", () => {
            const reading = opening.result
              .transaction(storage.drafts)
              .objectStore(storage.drafts)
              .getAll();
            reading.addEventListener("success", () => {
              opening.result.close();
              const deleting = indexedDB.deleteDatabase(storage.database);
              deleting.addEventListener("success", () => resolve(reading.result));
            });
          });
        }),
      unsentStorage,
    ),
  );

const leaveOnce = (window: Page) =>
  leaveUnsent(window, kept.ref.sessionId, words, async (done) => {
    expect(await done()).toBe(true);
  });

beforeAll(async () => {
  host.listen(0, "127.0.0.1");
  await once(host, "listening");
  browser = await chromium.launch();
}, 30_000);

afterEach(async () => {
  imageAnswer = storedImage;
  await page?.close();
  page = undefined;
});

afterAll(async () => {
  await browser?.close();
  host.close();
  await once(host, "close");
});

describe("a launch test's wait", () => {
  it("ends at its limit while an answer never comes", async () => {
    const { promise: never } = Promise.withResolvers<undefined>();

    await expect(
      pollUntilFound(
        () => never,
        20,
        () => undefined,
      ),
    ).rejects.toThrow("not within 0.02 seconds");
  });
});

describe("leaving unsent text and an image for the launch test", () => {
  it("puts the image beside the text that was kept", async () => {
    const window = await openPage(wholeAddress());

    await leaveOnce(window);

    expect(await draftsLeft(window)).toEqual([
      { ...kept, draft: { text: words, images: [{ image: storedImage, name: "circle.png" }] } },
    ]);
  });

  it("refuses an address of the Shell in another shape, and writes nothing", async () => {
    const window = await openPage({ url: wholeAddress().url });

    await expect(leaveOnce(window)).rejects.toThrow(/access/u);

    expect(await window.getByRole("textbox").inputValue()).toBe("");
    expect(await draftsLeft(window)).toEqual([kept]);
  });

  it("refuses an image of the Host in another shape, and writes nothing", async () => {
    imageAnswer = { ...storedImage, size: "large" };
    const window = await openPage(wholeAddress());

    await expect(leaveOnce(window)).rejects.toThrow(/size/u);

    expect(await window.getByRole("textbox").inputValue()).toBe("");
    expect(await draftsLeft(window)).toEqual([kept]);
  });

  it.each([
    { when: "at a read", how: "read" },
    { when: "at the write", how: "write" },
    { when: "once the write is asked for", how: "afterWrite" },
  ] as const)(
    "fails with what the database throws $when, and leaves it closed and as it was",
    async ({ how }) => {
      const window = await openPage(wholeAddress());
      await window.evaluate((at) => {
        const drafts = IDBObjectStore.prototype;
        const { getAll, put } = drafts;
        const refuse = () => {
          Object.assign(drafts, { getAll, put });
          throw new Error("The database throws.");
        };
        if (at === "read") {
          drafts.getAll = refuse;
        } else if (at === "write") {
          drafts.put = refuse;
        } else {
          drafts.put = function (record, key) {
            drafts.getAll = refuse;
            return put.call(this, record, key);
          };
        }
      }, how);

      await expect(leaveOnce(window)).rejects.toThrow("The database throws.");

      expect(await draftsLeft(window)).toEqual([kept]);
    },
  );
});
