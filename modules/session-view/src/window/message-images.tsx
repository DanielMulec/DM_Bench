import { text } from "@dm-bench/core/texts";
import type { StoredImage } from "@dm-bench/core/shapes";
import { createContext, useContext } from "react";

import { HostImage } from "./host-image.tsx";
import type { ImageAt } from "./host-image.tsx";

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
  const label = text("session.message.image", { number: String(number) });
  return (
    <HostImage id={image.id} label={label} imageAt={imageAt} square="size-16 rounded-xl">
      {(address) => (
        <img
          src={address}
          alt={label}
          data-image-id={image.id}
          className="max-h-56 max-w-full rounded-xl border"
        />
      )}
    </HostImage>
  );
};

export const MessageImages = ({ images }: { readonly images: ReadonlyArray<StoredImage> }) => {
  const imageAt = useContext(MessageImageReader);
  return imageAt === null
    ? null
    : images.map((image, place) => (
        <MessageImage key={image.id} image={image} number={place + 1} imageAt={imageAt} />
      ));
};
