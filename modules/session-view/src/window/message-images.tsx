import { useAtomValue } from "@effect/atom-react";
import type { ImageFailure } from "@dm-bench/core/client";
import { text } from "@dm-bench/core/texts";
import type { ImageId, StoredImage } from "@dm-bench/core/shapes";
import { TriangleAlertIcon } from "@dm-bench/ui/icons";
import type { Atom } from "effect/reactivity";
import { AsyncResult } from "effect/reactivity";
import { createContext, useContext } from "react";

import { notStoredText } from "./image-texts.ts";

/** The address of a stored image in the page's own memory while it is shown, read from the Host. */
export type ImageAt = (id: ImageId) => Atom.Atom<AsyncResult.AsyncResult<string, ImageFailure>>;

/** How the shown Session reads its messages' images from the Host, for each message wherever it stands. */
export const MessageImageReader = createContext<ImageAt | null>(null);

const MessageImage = ({
  image,
  number,
  imageAt,
}: {
  readonly image: StoredImage;
  readonly number: number;
  readonly imageAt: ImageAt;
}) => {
  const read = useAtomValue(imageAt(image.id));
  const alt = text("session.message.image", { number: String(number) });
  if (AsyncResult.isSuccess(read)) {
    return (
      <img
        src={read.value}
        alt={alt}
        data-image-id={image.id}
        className="max-h-56 max-w-full rounded-xl border"
      />
    );
  }
  const failure = AsyncResult.isFailure(read)
    ? AsyncResult.error(read).pipe((found) => (found._tag === "Some" ? found.value : undefined))
    : undefined;
  return failure === undefined ? (
    <div role="img" aria-label={alt} aria-busy className="size-16 rounded-xl border bg-muted" />
  ) : (
    <div
      role="img"
      aria-label={text("session.message.imageNotShown", { reason: notStoredText(failure) })}
      title={text("session.message.imageNotShown", { reason: notStoredText(failure) })}
      className="flex size-16 items-center justify-center rounded-xl border bg-muted text-muted-foreground"
    >
      <TriangleAlertIcon aria-hidden className="size-4" />
    </div>
  );
};

/**
 * The images of a user's message, one that started its Turn or one sent into it, as Variant A
 * draws them above its bubble: each up to 14 rem high, read from the Host while it is shown,
 * as `MessageImageReader` reads them; none where nothing reads them.
 */
export const MessageImages = ({ images }: { readonly images: ReadonlyArray<StoredImage> }) => {
  const imageAt = useContext(MessageImageReader);
  return imageAt === null
    ? null
    : images.map((image, place) => (
        <MessageImage key={image.id} image={image} number={place + 1} imageAt={imageAt} />
      ));
};
