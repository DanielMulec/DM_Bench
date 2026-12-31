import { WindowClient } from "@dm-bench/core/client";
import type { ImageFailure, UnsentDraft } from "@dm-bench/core/client";
import { imageLimits, imageSignatureLength, imageTypeOf } from "@dm-bench/core/shapes";
import type { ImageId, StoredImage } from "@dm-bench/core/shapes";
import { Deferred, Effect, Option } from "effect";
import type { Cause } from "effect";
import { Atom, AtomRegistry } from "effect/reactivity";
import type { AsyncResult } from "effect/reactivity";

export type NotStored = ImageFailure | { readonly _tag: "Unreadable" };

export type AttachedState =
  | { readonly _tag: "Uploading" }
  | { readonly _tag: "Stored"; readonly image: StoredImage }
  | { readonly _tag: "Failed"; readonly why: NotStored };

/**
 * An image attached to the message being written, shown at once from its local file, or from the
 * Host when it was attached before the page was loaded.
 */
export interface AttachedImage {
  /** The Client's own key of the attachment. */
  readonly key: string;
  readonly name: string;
  readonly size: number;
  /**
   * The address of the local file in the page's own memory, given up when it leaves the box, or
   * null for one shown from the Host.
   */
  readonly preview: string | null;
  readonly state: AttachedState;
}

export type FileRefusal =
  | "imagesNotTaken"
  | "typeNotTaken"
  | "tooLarge"
  | "tooMany"
  | "tooLargeTogether"
  | "unreadable";

export interface RefusedFile {
  readonly name: string;
  readonly reason: FileRefusal;
}

/** The files a paste or a drop brought where the Harness takes no images: each refused for it. */
export const refusedWithoutImages = (files: ReadonlyArray<File>): ReadonlyArray<RefusedFile> =>
  files.map(({ name }) => ({ name, reason: "imagesNotTaken" }));

/**
 * A picked file, with the type its first bytes tell, null for none DM Bench takes, or undefined
 * when they could not be read.
 */
interface PickedFile {
  readonly file: File;
  readonly type: ReturnType<typeof imageTypeOf> | undefined;
}

interface AttachmentBudget {
  readonly count: number;
  readonly bytes: number;
}

const refusalOf = (
  { file, type }: PickedFile,
  budget: AttachmentBudget,
): FileRefusal | undefined => {
  if (type === undefined) {
    return "unreadable";
  }
  if (type === null) {
    return "typeNotTaken";
  }
  if (file.size > imageLimits.bytesPerImage) {
    return "tooLarge";
  }
  if (budget.count >= imageLimits.imagesPerMessage) {
    return "tooMany";
  }
  return budget.bytes + file.size > imageLimits.bytesPerMessage ? "tooLargeTogether" : undefined;
};

const partitionPicked = (
  attached: ReadonlyArray<Pick<AttachedImage, "size">>,
  picked: ReadonlyArray<PickedFile>,
): { readonly accepted: ReadonlyArray<File>; readonly refused: ReadonlyArray<RefusedFile> } => {
  let budget: AttachmentBudget = {
    count: attached.length,
    bytes: attached.reduce((total, { size }) => total + size, 0),
  };
  const accepted: Array<File> = [];
  const refused: Array<RefusedFile> = [];
  for (const one of picked) {
    const reason = refusalOf(one, budget);
    if (reason === undefined) {
      accepted.push(one.file);
      budget = { count: budget.count + 1, bytes: budget.bytes + one.file.size };
    } else {
      refused.push({ name: one.file.name, reason });
    }
  }
  return { accepted, refused };
};

/** The images of the message once every one is stored; none while one is on its way or failed. */
export const storedImagesOf = (
  attached: ReadonlyArray<AttachedImage>,
): Option.Option<ReadonlyArray<StoredImage>> =>
  Option.all(
    attached.map(({ state }) =>
      state._tag === "Stored" ? Option.some(state.image) : Option.none<StoredImage>(),
    ),
  );

const readSignature = (file: File) =>
  Effect.tryPromise(() => file.slice(0, imageSignatureLength).arrayBuffer()).pipe(
    Effect.timeout("10 seconds"),
    Effect.map((first): PickedFile => ({ file, type: imageTypeOf(new Uint8Array(first)) })),
    Effect.orElseSucceed((): PickedFile => ({ file, type: undefined })),
  );

const connection = Effect.flatMap(WindowClient, (window) => window.connection);

const giveUp = (images: ReadonlyArray<AttachedImage>) =>
  Effect.sync(() => {
    for (const { preview } of images) {
      if (preview !== null) {
        URL.revokeObjectURL(preview);
      }
    }
  });

/**
 * The atoms that change the images in `attached`, kept for the page's life. A pick is checked with
 * the images `kept` before, and `checking` holds the message back meanwhile; then each accepted
 * image is shown at once from its local file and sent to the Host in a request of its own.
 */
export const makeAttachedAtoms = (
  runtime: Atom.AtomRuntime<WindowClient>,
  attached: Atom.Writable<ReadonlyArray<AttachedImage>>,
  kept: Atom.Atom<AsyncResult.AsyncResult<UnsentDraft, Cause.NoSuchElementError>>,
) => {
  const refused = Atom.keepAlive(Atom.make<ReadonlyArray<RefusedFile>>([]));
  const checking = Atom.keepAlive(Atom.make(0));
  const removals = new Map<string, Deferred.Deferred<void>>();
  const settle = (registry: AtomRegistry.AtomRegistry, key: string, state: AttachedState) =>
    registry.set(
      attached,
      registry.get(attached).map((image) => (image.key === key ? { ...image, state } : image)),
    );
  const upload = (
    registry: AtomRegistry.AtomRegistry,
    key: string,
    file: File,
    removed: Deferred.Deferred<void>,
  ) =>
    Effect.raceFirst(
      Effect.tryPromise(() => file.arrayBuffer()).pipe(
        Effect.mapError((): NotStored => ({ _tag: "Unreadable" })),
        Effect.flatMap((bytes) =>
          Effect.flatMap(connection, ({ images }) => images.store(new Uint8Array(bytes))),
        ),
        Effect.match({
          onFailure: (why) => settle(registry, key, { _tag: "Failed", why }),
          onSuccess: (image) => settle(registry, key, { _tag: "Stored", image }),
        }),
      ),
      Deferred.await(removed),
    ).pipe(Effect.ensuring(Effect.sync(() => removals.delete(key))));
  const attach = Atom.keepAlive(
    runtime.fn(
      (files: ReadonlyArray<File>, get) =>
        Effect.gen(function* () {
          const registry = yield* AtomRegistry.AtomRegistry;
          registry.set(checking, registry.get(checking) + 1);
          const added = yield* get.result(kept).pipe(
            Effect.andThen(Effect.forEach(files, readSignature)),
            Effect.map((picked) => {
              const sorted = partitionPicked(registry.get(attached), picked);
              const accepted = sorted.accepted.map((file) => {
                const image: AttachedImage = {
                  key: globalThis.crypto.randomUUID(),
                  name: file.name,
                  size: file.size,
                  preview: URL.createObjectURL(file),
                  state: { _tag: "Uploading" },
                };
                removals.set(image.key, Deferred.makeUnsafe<void>());
                return { file, image };
              });
              registry.set(refused, sorted.refused);
              if (accepted.length > 0) {
                registry.set(attached, [
                  ...registry.get(attached),
                  ...accepted.map(({ image }) => image),
                ]);
              }
              return accepted;
            }),
            Effect.ensuring(Effect.sync(() => registry.set(checking, registry.get(checking) - 1))),
          );
          yield* Effect.forEach(
            added,
            ({ file, image }) => {
              const removed = removals.get(image.key);
              return removed === undefined
                ? Effect.void
                : upload(registry, image.key, file, removed);
            },
            { concurrency: "unbounded", discard: true },
          );
        }),
      { concurrent: true },
    ),
  );
  const remove = Atom.keepAlive(
    runtime.fn(
      (key: string, get) => {
        const leaving = get(attached).filter((image) => image.key === key);
        get.set(
          attached,
          get(attached).filter((image) => image.key !== key),
        );
        const removed = removals.get(key);
        return Effect.andThen(
          removed === undefined ? Effect.void : Deferred.succeed(removed, undefined),
          giveUp(leaving),
        );
      },
      { concurrent: true },
    ),
  );
  const release = (sent: ReadonlyArray<AttachedImage>) => giveUp(sent);
  const image = Atom.family((id: ImageId) =>
    runtime.atom(
      Effect.gen(function* () {
        const { images } = yield* connection;
        const blob = yield* images.read(id);
        return yield* Effect.acquireRelease(
          Effect.sync(() => URL.createObjectURL(blob)),
          (address) => Effect.sync(() => URL.revokeObjectURL(address)),
        );
      }),
    ),
  );
  return { refused, checking, attach, remove, release, image };
};

export type AttachedAtoms = ReturnType<typeof makeAttachedAtoms>;
