import { Data, Effect, Option } from "effect";

import type { HarnessAdapter, MessageImage } from "../harness-contract.ts";
import { imageLimits, imageTypeOf } from "../shapes.ts";
import type { MessageImagesRefusal, StoredImage } from "../shapes.ts";
import type { StoredImages } from "../stored-images.ts";

/** An image a message names: as the Host stored it, and as its Harness is handed it. */
export interface ImageOfMessage {
  readonly stored: StoredImage;
  readonly handed: MessageImage;
}

/** The images of a message as the Host stored them, which its Session Item records. */
export const storedOf = (images: ReadonlyArray<ImageOfMessage>): ReadonlyArray<StoredImage> =>
  images.map(({ stored }) => stored);

export const handedOf = (images: ReadonlyArray<ImageOfMessage>): ReadonlyArray<MessageImage> =>
  images.map(({ handed }) => handed);

/** The images a message names cannot be handed to the Harness. */
export class ImagesRefused extends Data.TaggedError("ImagesRefused")<{
  readonly reason: MessageImagesRefusal;
  readonly message: string;
}> {}

const refuseImages = (reason: MessageImagesRefusal, message: string) =>
  Effect.fail(new ImagesRefused({ reason, message }));

const tooLargeTogether = refuseImages(
  "imagesTooLarge",
  "The images of a message are 80 MiB at most together.",
);

const notFound = (id: string) =>
  refuseImages("imageNotFound", `The Host has no image with the id ${id}.`);

/**
 * The images a message names, in order, read whole; refused when the Harness takes none, past 20
 * images, 80 MiB together or 10 MiB in one, or for one not stored, unreadable or no longer of its
 * stored type. It reads no Session's state, so it runs before the permit ordering the messages.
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
    return yield* refuseImages("imagesNotTaken", "The Harness takes no images with a message.");
  }
  if (ids.length > imageLimits.imagesPerMessage) {
    return yield* refuseImages("tooManyImages", "A message has 20 images at most.");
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
      return yield* refuseImages(
        "imageTypeNotTaken",
        `The image ${stored.id} is no longer a PNG, a JPEG, a GIF or a WebP file of the type it was stored as.`,
      );
    }
    if (bytes.byteLength > imageLimits.bytesPerImage) {
      return yield* refuseImages("imageTooLarge", `The image ${stored.id} is larger than 10 MiB.`);
    }
    read.push({ stored, handed: handed.value });
  }
  const bytesRead = read.reduce((total, { handed }) => total + handed.bytes.byteLength, 0);
  if (bytesRead > imageLimits.bytesPerMessage) {
    return yield* tooLargeTogether;
  }
  return read;
});
