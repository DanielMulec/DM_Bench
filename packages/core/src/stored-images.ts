import { Clock, Context, Effect, FileSystem, Layer, Option, Schema } from "effect";
import { SqlSchema } from "effect/sql";
import { randomUUID } from "node:crypto";
import { join, resolve } from "node:path";

import { Database } from "./database/database.ts";
import { ImageId, imageLimits, imageTypeOf, isImageId, StoredImage } from "./shapes.ts";
import type { ImageRefusal, ImageType } from "./shapes.ts";

/** The folder of the Data Folder in which the Host keeps the files it stored. */
export const filesFolderName = "files";

/** An image the Host did not store, and why: its type is not one DM Bench takes, or it is too large. */
export class ImageNotStored extends Schema.TaggedError<
  ImageNotStored,
  { readonly brand: unique symbol }
>()("ImageNotStored", {
  reason: Schema.Literals(["typeNotTaken", "tooLarge"] satisfies ReadonlyArray<ImageRefusal>),
  message: Schema.String,
}) {}

/** An image's bytes, under the type the Host told from them. */
export interface ImageBytes {
  readonly type: ImageType;
  readonly bytes: Uint8Array;
}

/**
 * The images the Host stored, each as a file in its folder of files inside the Data Folder,
 * under an id the Host made, and listed in the Core's database with its type, its size and
 * when it was stored. The file is written before the image is listed, so that an image listed
 * always has its file. A fault of the folder fails the request that met it, never the Host.
 */
export class StoredImages extends Context.Service<
  StoredImages,
  {
    /**
     * Stores the bytes as an image, once they are of a type DM Bench takes, told by their first
     * bytes, and 10 MiB at most.
     */
    readonly store: (bytes: Uint8Array) => Effect.Effect<StoredImage, ImageNotStored>;
    /** The image with that id, none for an id the Host did not make or no longer lists. */
    readonly find: (id: string) => Effect.Effect<Option.Option<StoredImage>>;
    /** The bytes of the image with that id, none for an id the Host did not make or no longer lists. */
    readonly read: (id: string) => Effect.Effect<Option.Option<ImageBytes>>;
  }
>()("dm-bench/core/StoredImages") {
  static readonly layer = (dataFolder: string) =>
    Layer.effect(
      StoredImages,
      Effect.gen(function* () {
        const sql = yield* Database;
        const fs = yield* FileSystem.FileSystem;
        const folder = join(resolve(dataFolder), filesFolderName);

        const listed = SqlSchema.findOneOption({
          Request: ImageId,
          Result: StoredImage,
          execute: (id) => sql`SELECT id, type, size FROM stored_files WHERE id = ${id}`,
        });

        const find = (id: string) =>
          isImageId(id)
            ? listed(id).pipe(Effect.map(Option.map((row) => new StoredImage(row))), Effect.orDie)
            : Effect.succeedNone;

        const store = Effect.fnUntraced(function* (bytes: Uint8Array) {
          if (bytes.byteLength > imageLimits.bytesPerImage) {
            return yield* new ImageNotStored({
              reason: "tooLarge",
              message: "An image is 10 MiB at most.",
            });
          }
          const type = imageTypeOf(bytes);
          if (type === null) {
            return yield* new ImageNotStored({
              reason: "typeNotTaken",
              message: "An image is a PNG, a JPEG, a GIF or a WebP file, told by its first bytes.",
            });
          }
          const image = new StoredImage({
            id: ImageId.make(randomUUID()),
            type,
            size: bytes.byteLength,
          });
          const file = join(folder, image.id);
          yield* fs.makeDirectory(folder, { recursive: true, mode: 0o700 }).pipe(Effect.orDie);
          yield* fs.writeFile(file, bytes, { flag: "wx", mode: 0o600 }).pipe(Effect.orDie);
          const storedAt = yield* Clock.currentTimeMillis;
          yield* sql`INSERT INTO stored_files (id, type, size, stored_at)
                     VALUES (${image.id}, ${image.type}, ${image.size}, ${storedAt})`.pipe(
            Effect.tapError(() => fs.remove(file).pipe(Effect.ignore)),
            Effect.orDie,
          );
          return image;
        }, Effect.uninterruptible);

        const read = (id: string) =>
          Effect.flatMap(
            find(id),
            Option.match({
              onNone: () => Effect.succeedNone,
              onSome: (image) =>
                fs.readFile(join(folder, image.id)).pipe(
                  Effect.map((bytes) => Option.some<ImageBytes>({ type: image.type, bytes })),
                  Effect.catch((error) =>
                    Effect.as(
                      Effect.logWarning("A stored image's file could not be read.", error.message),
                      Option.none(),
                    ),
                  ),
                ),
            }),
          );

        return StoredImages.of({ store, find, read });
      }),
    );
}
