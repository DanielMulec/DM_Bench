import { useAtomValue } from "@effect/atom-react";
import type { ImageFailure } from "@dm-bench/core/client";
import { text } from "@dm-bench/core/texts";
import type { ImageId } from "@dm-bench/core/shapes";
import { TriangleAlertIcon } from "@dm-bench/ui/icons";
import { AsyncResult } from "effect/reactivity";
import type { Atom } from "effect/reactivity";
import type { ReactNode } from "react";

import { notStoredText } from "./image-texts.ts";

/** The address of a stored image in the page's own memory while it is shown, read from the Host. */
export type ImageAt = (id: ImageId) => Atom.Atom<AsyncResult.AsyncResult<string, ImageFailure>>;

/**
 * A stored image, drawn by `children` once it is read from the Host: until then a muted square, and
 * one with an alert icon and the reason when it cannot be shown. `square` sizes and rounds both.
 */
export const HostImage = ({
  id,
  label,
  imageAt,
  square,
  children,
}: {
  readonly id: ImageId;
  readonly label: string;
  readonly imageAt: ImageAt;
  readonly square: string;
  readonly children: (address: string) => ReactNode;
}) => {
  const read = useAtomValue(imageAt(id));
  if (AsyncResult.isSuccess(read)) {
    return children(read.value);
  }
  const failure = AsyncResult.isFailure(read) ? AsyncResult.error(read) : undefined;
  if (failure?._tag !== "Some") {
    return <div role="img" aria-label={label} aria-busy className={`${square} border bg-muted`} />;
  }
  const notShown = text("session.message.imageNotShown", { reason: notStoredText(failure.value) });
  return (
    <div
      role="img"
      aria-label={notShown}
      title={notShown}
      className={`${square} flex items-center justify-center border bg-muted text-muted-foreground`}
    >
      <TriangleAlertIcon aria-hidden className="size-4" />
    </div>
  );
};
