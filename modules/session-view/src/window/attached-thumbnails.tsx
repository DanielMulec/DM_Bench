import { useAtomValue } from "@effect/atom-react";
import { text } from "@dm-bench/core/texts";
import type { StoredImage } from "@dm-bench/core/shapes";
import { TriangleAlertIcon, XIcon } from "@dm-bench/ui/icons";
import { Spinner } from "@dm-bench/ui/spinner";
import { AsyncResult } from "effect/reactivity";

import type { AttachedImage } from "../client.ts";
import { notStoredText } from "./image-texts.ts";
import type { ImageAt } from "./message-images.tsx";

const stateLabel = (image: AttachedImage): string => {
  switch (image.state._tag) {
    case "Uploading":
      return text("session.attached.uploading", { name: image.name });
    case "Failed":
      return text("session.attached.failed", {
        name: image.name,
        reason: notStoredText(image.state.why),
      });
    case "Stored":
      return image.name;
  }
};

const Picture = ({ src, label }: { readonly src: string; readonly label: string }) => (
  <img src={src} alt={label} className="size-16 rounded-lg border object-cover object-top" />
);

const PictureFromHost = ({
  image,
  label,
  imageAt,
}: {
  readonly image: StoredImage;
  readonly label: string;
  readonly imageAt: ImageAt;
}) => {
  const read = useAtomValue(imageAt(image.id));
  if (AsyncResult.isSuccess(read)) {
    return <Picture src={read.value} label={label} />;
  }
  const failure = AsyncResult.isFailure(read) ? AsyncResult.error(read) : undefined;
  if (failure?._tag !== "Some") {
    return (
      <div role="img" aria-label={label} aria-busy className="size-16 rounded-lg border bg-muted" />
    );
  }
  const notShown = text("session.message.imageNotShown", { reason: notStoredText(failure.value) });
  return (
    <div
      role="img"
      aria-label={notShown}
      title={notShown}
      className="flex size-16 items-center justify-center rounded-lg border bg-muted text-muted-foreground"
    >
      <TriangleAlertIcon aria-hidden className="size-4" />
    </div>
  );
};

const Thumbnail = ({
  image,
  imageAt,
  onRemove,
}: {
  readonly image: AttachedImage;
  readonly imageAt: ImageAt;
  readonly onRemove: () => void;
}) => (
  <li className="relative" data-state={image.state._tag} title={stateLabel(image)}>
    {image.preview !== null ? <Picture src={image.preview} label={stateLabel(image)} /> : null}
    {image.preview === null && image.state._tag === "Stored" ? (
      <PictureFromHost image={image.state.image} label={stateLabel(image)} imageAt={imageAt} />
    ) : null}
    {image.state._tag === "Uploading" ? (
      <span className="absolute inset-0 flex items-center justify-center rounded-lg bg-background/60">
        <Spinner className="size-4" />
      </span>
    ) : null}
    {image.state._tag === "Failed" ? (
      <span className="absolute inset-0 flex items-center justify-center rounded-lg border border-destructive bg-background/70 text-destructive">
        <TriangleAlertIcon aria-hidden className="size-4" />
      </span>
    ) : null}
    <button
      type="button"
      aria-label={text("session.attached.remove", { name: image.name })}
      title={text("session.attached.remove", { name: image.name })}
      onClick={onRemove}
      className="absolute -top-2 -right-2 flex size-6 items-center justify-center rounded-full border bg-popover text-popover-foreground shadow-sm after:absolute after:-inset-2 hover:bg-muted"
    >
      <XIcon aria-hidden className="size-3.5" />
    </button>
  </li>
);

/**
 * The row of square thumbnails above the message box's text, as Variant A draws it, each from
 * its local file or from the Host, with a control that removes it, and showing that it is on its way to the
 * Host or that it failed; under the row, the reason each failed.
 */
export const AttachedThumbnails = ({
  images,
  imageAt,
  onRemove,
}: {
  readonly images: ReadonlyArray<AttachedImage>;
  readonly imageAt: ImageAt;
  readonly onRemove: (key: string) => void;
}) => {
  if (images.length === 0) {
    return null;
  }
  const failed = images.filter((image) => image.state._tag === "Failed");
  return (
    <div className="px-4 pt-4">
      <ul aria-label={text("session.attached")} className="flex flex-wrap gap-2.5">
        {images.map((image) => (
          <Thumbnail
            key={image.key}
            image={image}
            imageAt={imageAt}
            onRemove={() => onRemove(image.key)}
          />
        ))}
      </ul>
      {failed.map((image) => (
        <p
          key={image.key}
          role="alert"
          className="mt-2 flex items-start gap-1.5 text-[13px] text-pretty text-destructive"
        >
          <TriangleAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          {stateLabel(image)}
        </p>
      ))}
    </div>
  );
};
