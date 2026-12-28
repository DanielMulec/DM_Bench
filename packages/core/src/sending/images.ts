import { Effect, Option } from "effect";

import type { HarnessAdapter, MessageImage } from "../harness-contract.ts";
import { imageLimits, imageTypeOf } from "../shapes.ts";
import type { StoredImage } from "../shapes.ts";
import type { StoredImages } from "../stored-images.ts";
import { refuse } from "./refusals.ts";

/** An image a message names: as the Host stored it, and as its Harness is handed it. */
export interface ImageOfMessage {
  readonly stored: StoredImage;
  readonly handed: MessageImage;
}

/** The images of a message as the Host stored them, which its Session Item records. */
export const storedOf = (images: ReadonlyArray<ImageOfMessage>): ReadonlyArray<StoredImage> =>
  images.map(({ stored }) => stored);

/** The images of a message as its Harness is handed them. */
export const handedOf = (images: ReadonlyArray<ImageOfMessage>): ReadonlyArray<MessageImage> =>
  images.map(({ handed }) => handed);

const tooLargeTogether = refuse(
  "imagesTooLarge",
  "The images of a message are 80 MiB at most together.",
);

const notFound = (id: string) =>
  refuse("imageNotFound", `The Host has no image with the id ${id}.`);

/**
 * The images a message names, in the order named, each read whole from the Host's files;
 * refused when the Harness takes no images, when there are more than 20, when an id names no
 * image the Host stored or whose file it cannot read, when they pass 80 MiB together, and, as
 * the limits are checked again on the bytes read, when a file's first bytes no longer tell the
 * type it was stored as, one DM Bench takes, or it has grown past 10 MiB. It reads no Session's
 * state, so it runs before the permit that orders the Sessions' messages, also for a message
 * sent into a running Turn.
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
    return yield* tooLargeTogether;
  }
  const read: Array<ImageOfMessage> = [];
  for (const stored of found) {
    const handed = yield* images.read(stored.id);
    if (Option.isNone(handed)) {
      return yield* notFound(stored.id);
    }
    const { bytes } = handed.value;
    if (imageTypeOf(bytes) !== stored.type) {
      return yield* refuse(
        "imageTypeNotTaken",
        `The image ${stored.id} is no longer a PNG, a JPEG, a GIF or a WebP file of the type it was stored as.`,
      );
    }
    if (bytes.byteLength > imageLimits.bytesPerImage) {
      return yield* refuse("imageTooLarge", `The image ${stored.id} is larger than 10 MiB.`);
    }
    read.push({ stored, handed: handed.value });
  }
  const bytesRead = read.reduce((total, { handed }) => total + handed.bytes.byteLength, 0);
  if (bytesRead > imageLimits.bytesPerMessage) {
    return yield* tooLargeTogether;
  }
  return read;
});
