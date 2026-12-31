import { draftsKeptOf } from "@dm-bench/core/test-unsent";
import { text } from "@dm-bench/core/texts";
import { commands } from "vite-plus/test/browser";

import { dataCarrying } from "./files.ts";
import type { FileHanded } from "./files.ts";
import { imageDescribed } from "./recordings.ts";

export type ImageFile = FileHanded & { readonly type: string };

export const imageFilesOf = async (recording: string): Promise<ReadonlyArray<ImageFile>> =>
  (await commands.recordedImages(recording)).map(({ base64, type }, place) => ({
    name: `picture-${place + 1}.png`,
    type,
    bytes: Uint8Array.from(atob(base64), (character) => character.charCodeAt(0)),
  }));

export const pickFiles = (view: Window | null, files: ReadonlyArray<ImageFile>) => {
  const picker = view?.document.querySelector<HTMLInputElement>("input[type=file]");
  if (picker === null || picker === undefined) {
    throw new Error("The page has no file picker.");
  }
  picker.files = dataCarrying(files).files;
  picker.dispatchEvent(new Event("change", { bubbles: true }));
};

export const thumbnailsIn = (view: Window | null) =>
  [
    ...(view?.document.querySelectorAll<HTMLElement>(
      `[aria-label="${text("session.attached")}"] li`,
    ) ?? []),
  ].map((thumbnail) => thumbnail.dataset["state"] ?? "");

/**
 * Has the page's requests that store an image wait until the test lets them go, or fail as a
 * Host that cannot be reached.
 */
export const holdStoring = (view: Window | null, how: "wait" | "fail") => {
  const letGo = Promise.withResolvers<void>();
  if (view !== null) {
    const fetchOfThePage = view.fetch.bind(view);
    view.fetch = async (input, init) => {
      if (init?.method === "POST" && String(input).endsWith("/images")) {
        if (how === "fail") {
          throw new TypeError("Failed to fetch");
        }
        await letGo.promise;
      }
      return fetchOfThePage(input, init);
    };
  }
  return letGo.resolve;
};

export const theCircle = async (recording = imageDescribed) => {
  const [circle] = await imageFilesOf(recording);
  if (circle === undefined) {
    throw new Error("The recording holds no image.");
  }
  return circle;
};

/** The one draft kept of the Session, each image by its name and its stored file. */
export const draftKeptOf = async (sessionId: string) => {
  const [kept, ...others] = await draftsKeptOf(sessionId);
  return kept === undefined || others.length > 0
    ? undefined
    : {
        text: kept.draft.text,
        images: kept.draft.images.map(({ image, name }) => [name, image.id]),
      };
};
