import {
  Clock,
  Context,
  Duration,
  Effect,
  FileSystem,
  Layer,
  Option,
  Schema,
  Semaphore,
} from "effect";
import type { Cause } from "effect";
import { SqlSchema } from "effect/sql";
import { randomUUID } from "node:crypto";
import { join, resolve } from "node:path";

import { Database } from "./database/database.ts";
import { ImageId, imageLimits, imageTypeOf, isImageId, StoredImage } from "./shapes.ts";
import type { ImageRefusal, ImageType, SessionId } from "./shapes.ts";

/** The folder of the Data Folder in which the Host keeps the files it stored. */
export const filesFolderName = "files";

const unnamedFilesKeptFor = Duration.hours(24);

const logFailure = (what: string) =>
  Effect.catchCause((cause: Cause.Cause<unknown>) => Effect.logWarning(what, cause));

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
 * A file is removed before its listing, so that a file whose removal failed stays listed and is
 * tried again by the next removal of unnamed files; a removal that fails goes to the log, and the
 * other files are removed all the same. One removal runs at a time, and none while an image
 * is being stored.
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
    /** The ids of the images the saved messages of the Session name; none, logged, where they cannot be read. */
    readonly namedIn: (sessionId: SessionId) => Effect.Effect<ReadonlyArray<ImageId>>;
    /** Removes each of these images that no saved message names, its file and its listing. */
    readonly removeUnnamed: (ids: ReadonlyArray<ImageId>) => Effect.Effect<void>;
    /**
     * Runs `use` while no stored file is removed, once each of these images is still listed and
     * has its file, and gives its result; none, without running it, when one has not. A message
     * that names images is saved inside it, so that a removal sees the message or the message
     * sees the image gone.
     */
    readonly keeping: <A, E, R>(
      ids: ReadonlyArray<ImageId>,
      use: Effect.Effect<A, E, R>,
    ) => Effect.Effect<Option.Option<A>, E, R>;
    /**
     * Removes every file in the folder of files that no saved message names and that is older
     * than `unnamedFilesKeptFor` by the Host's clock: a listed one by when it was stored, and one
     * the Host made and never listed, as when it stopped between writing it and listing it, by
     * when the file was last written.
     */
    readonly removeOldUnnamed: Effect.Effect<void>;
  }
>()("dm-bench/core/StoredImages") {
  static readonly layer = (dataFolder: string) =>
    Layer.effect(
      StoredImages,
      Effect.gen(function* () {
        const sql = yield* Database;
        const fs = yield* FileSystem.FileSystem;
        const folder = join(resolve(dataFolder), filesFolderName);

        const removing = yield* Semaphore.make(1);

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
          yield* removing.withPermit(
            Effect.gen(function* () {
              yield* fs.makeDirectory(folder, { recursive: true, mode: 0o700 }).pipe(Effect.orDie);
              yield* fs.writeFile(file, bytes, { flag: "wx", mode: 0o600 }).pipe(Effect.orDie);
              const storedAt = yield* Clock.currentTimeMillis;
              yield* sql`INSERT INTO stored_files (id, type, size, stored_at)
                         VALUES (${image.id}, ${image.type}, ${image.size}, ${storedAt})`.pipe(
                Effect.tapError(() => fs.remove(file).pipe(Effect.ignore)),
                Effect.orDie,
              );
            }),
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

        const namedImageIds = (sessionId: SessionId | null) =>
          sql<{ readonly id: unknown }>`
            SELECT DISTINCT json_extract(image.value, '$.id') AS id
            FROM session_items AS item, json_each(item.content, '$.images') AS image
            WHERE item.kind = 'UserMessage'
              AND (${sessionId} IS NULL OR item.session_id = ${sessionId})`.pipe(
            Effect.map((rows) => rows.flatMap(({ id }) => (isImageId(id) ? [id] : []))),
          );

        const removeOne = (id: ImageId) =>
          fs.remove(join(folder, id), { force: true }).pipe(
            Effect.andThen(sql`DELETE FROM stored_files WHERE id = ${id}`),
            Effect.uninterruptible,
            Effect.catchCause((cause) =>
              Effect.logWarning("A stored file could not be removed.", id, cause),
            ),
          );

        const removeEachUnnamed = (
          ids: ReadonlyArray<ImageId>,
          unlisted: ReadonlyArray<ImageId> = [],
        ) =>
          ids.length + unlisted.length === 0
            ? Effect.void
            : removing.withPermit(
                Effect.gen(function* () {
                  const named = yield* namedImageIds(null);
                  const stillUnlisted = yield* Effect.filter(unlisted, (id) =>
                    Effect.map(find(id), Option.isNone),
                  );
                  yield* Effect.forEach(
                    [...ids, ...stillUnlisted].filter((id) => !named.includes(id)),
                    removeOne,
                    { discard: true },
                  );
                }),
              );

        const removeUnnamed = (ids: ReadonlyArray<ImageId>) =>
          removeEachUnnamed(ids).pipe(
            logFailure("The files of a deleted Session could not be removed."),
          );

        const filesInFolder = fs
          .readDirectory(folder)
          .pipe(
            Effect.catchTag("PlatformError", (error) =>
              Effect.as(
                error.reason._tag === "NotFound"
                  ? Effect.void
                  : Effect.logWarning(
                      "The folder of stored files could not be read.",
                      error.message,
                    ),
                [],
              ),
            ),
          );

        const unlistedOlderThan = Effect.fnUntraced(function* (
          listed: ReadonlySet<string>,
          cutoff: number,
        ) {
          const names: ReadonlyArray<string> = yield* filesInFolder;
          const unlisted = names.filter((name) => isImageId(name) && !listed.has(name));
          const old = yield* Effect.forEach(unlisted, (name) =>
            fs.stat(join(folder, name)).pipe(
              Effect.map(({ mtime }) =>
                Option.exists(mtime, (written) => written.getTime() < cutoff) ? [name] : [],
              ),
              Effect.orElseSucceed((): ReadonlyArray<string> => []),
            ),
          );
          return old.flat().filter(isImageId);
        });

        const removeOldUnnamed = Effect.gen(function* () {
          const cutoff = (yield* Clock.currentTimeMillis) - Duration.toMillis(unnamedFilesKeptFor);
          const listed = yield* sql<{ readonly id: string; readonly stored_at: number }>`
            SELECT id, stored_at FROM stored_files`;
          const oldListed = listed.flatMap(({ id, stored_at }) =>
            stored_at < cutoff && isImageId(id) ? [id] : [],
          );
          const oldUnlisted = yield* unlistedOlderThan(new Set(listed.map(({ id }) => id)), cutoff);
          yield* removeEachUnnamed(oldListed, oldUnlisted);
        }).pipe(logFailure("The stored files no saved message names could not be removed."));

        const stillStored = (id: ImageId) =>
          Effect.flatMap(find(id), (found) =>
            Option.isNone(found)
              ? Effect.succeed(false)
              : fs.exists(join(folder, id)).pipe(Effect.orElseSucceed(() => false)),
          );

        const keeping = <A, E, R>(ids: ReadonlyArray<ImageId>, use: Effect.Effect<A, E, R>) =>
          ids.length === 0
            ? Effect.asSome(use)
            : removing.withPermit(
                Effect.flatMap(Effect.forEach(ids, stillStored), (stored) =>
                  stored.every(Boolean) ? Effect.asSome(use) : Effect.succeedNone,
                ),
              );

        return StoredImages.of({
          store,
          find,
          read,
          namedIn: (sessionId) =>
            namedImageIds(sessionId).pipe(
              Effect.catchCause((cause) =>
                Effect.as(
                  Effect.logWarning(
                    "The images a Session's messages name could not be read.",
                    cause,
                  ),
                  [],
                ),
              ),
            ),
          removeUnnamed,
          removeOldUnnamed,
          keeping,
        });
      }),
    );
}
