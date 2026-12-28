import { Effect, Option } from "effect";

import type { HarnessAdapter, MessageImage } from "../harness-contract.ts";
import { imageLimits } from "../shapes.ts";
import type { StoredImage } from "../shapes.ts";
import type { StoredImages } from "../stored-images.ts";
import { refuse } from "./refusals.ts";

/** An image a message names: as the Host stored it, and as its Harness is handed it. */
export interface ImageOfMessage {
  readonly stored: StoredImage;
  readonly handed: MessageImage;
}

const notFound = (id: string) =>
  refuse("imageNotFound", `The Host has no image with the id ${id}.`);

/**
 * The images a message names, in the order named, each read whole from the Host's files;
 * refused when the Harness takes no images, when there are more than 20, when an id names no
 * image the Host stored or whose file it cannot read, and when they pass 80 MiB together. It
 * reads no Session's state, so it runs before the permit that orders the Sessions' messages.
 */
export const readImagesOfMessage = Effect.fnUntraced(function* (
  images: StoredImages["Service"],
  adapter: HarnessAdapter,
  ids: ReadonlyArray<string>,
) {
  if (ids.length === 0) {
    return [];
  }
  if (!adapter.capabilities.includes("images")) {
    return yield* refuse("imagesNotTaken", "The Harness takes no images with a message.");
  }
  if (ids.length > imageLimits.imagesPerMessage) {
    return yield* refuse("tooManyImages", "A message has 20 images at most.");
  }
  const found: Array<StoredImage> = [];
  for (const id of ids) {
    const image = yield* images.find(id);
    if (Option.isNone(image)) {
      return yield* notFound(id);
    }
    found.push(image.value);
  }
  if (found.reduce((total, { size }) => total + size, 0) > imageLimits.bytesPerMessage) {
    return yield* refuse("imagesTooLarge", "The images of a message are 80 MiB at most together.");
  }
  const read: Array<ImageOfMessage> = [];
  for (const stored of found) {
    const handed = yield* images.read(stored.id);
    if (Option.isNone(handed)) {
      return yield* notFound(stored.id);
    }
    read.push({ stored, handed: handed.value });
  }
  return read;
});

/** Refuses a message with images while a Turn runs in its Session; checked under the permit. */
export const refuseImagesWhileRunning = (
  images: ReadonlyArray<ImageOfMessage>,
  turnOpen: boolean,
) =>
  images.length > 0 && turnOpen
    ? refuse(
        "imagesWhileTurnRuns",
        "A Turn is running in the Session; a message with images can be sent when it has ended.",
      )
    : Effect.void;
