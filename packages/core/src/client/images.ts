import { Duration, Effect, Redacted, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import type { HttpClientResponse } from "effect/http";

import {
  accessHeader,
  hostHttpOrigin,
  ImageRefused,
  imagesPath,
  ImageType,
  StoredImage,
} from "../shapes.ts";
import type { ImageId, ImageRefusal } from "../shapes.ts";
import type { HostAddress } from "./connection.ts";

/**
 * Why an image was not stored or read, in the words it was reported in. `NotReached` also
 * covers an answer in no form the Client reads.
 */
export type ImageFailure =
  | { readonly _tag: "Refused"; readonly reason: ImageRefusal; readonly detail: string }
  | { readonly _tag: "NotReached"; readonly detail: string };

/**
 * The images of a Host over HTTP on its port, each request with the Client's access in the
 * access header and never in an address.
 */
export interface HostImages {
  readonly store: (bytes: Uint8Array) => Effect.Effect<StoredImage, ImageFailure>;
  /** The image with that id, under the type the Host serves it with. */
  readonly read: (id: ImageId) => Effect.Effect<Blob, ImageFailure>;
}

const decodeStored = Schema.decodeUnknownEffect(StoredImage);
const isImageType = Schema.is(ImageType);

const answeredInTime = <A>(asked: Effect.Effect<A, ImageFailure>) =>
  asked.pipe(
    Effect.timeoutOrElse({
      duration: Duration.minutes(1),
      orElse: () => Effect.fail(notReached({ message: "The Host did not answer in time." })),
    }),
  );
const decodeRefused = Schema.decodeUnknownEffect(ImageRefused);

const notReached = (cause: { readonly message: string }): ImageFailure => ({
  _tag: "NotReached",
  detail: cause.message,
});

const refusalOf = (response: HttpClientResponse.HttpClientResponse) =>
  response.json.pipe(
    Effect.flatMap(decodeRefused),
    Effect.mapError(notReached),
    Effect.flatMap(({ message, reason }): Effect.Effect<never, ImageFailure> =>
      Effect.fail({ _tag: "Refused", reason, detail: message }),
    ),
  );

export const hostImagesOf = (address: HostAddress): HostImages => {
  const images = `${hostHttpOrigin(address.url)}${imagesPath}`;
  const withAccess = HttpClientRequest.setHeader(accessHeader, Redacted.value(address.access));
  const sent = (request: HttpClientRequest.HttpClientRequest) =>
    Effect.flatMap(HttpClient.HttpClient, (client) => client.execute(withAccess(request))).pipe(
      Effect.provide(FetchHttpClient.layer),
      // A header the Host does not let through, as the `traceparent` and `b3` of a trace, fails
      // a browser's cross-origin check (https://fetch.spec.whatwg.org/#cors-preflight-fetch).
      Effect.provideService(HttpClient.TracerPropagationEnabled, false),
      Effect.mapError(notReached),
    );
  return {
    store: (bytes) =>
      answeredInTime(
        Effect.flatMap(
          sent(
            HttpClientRequest.post(images).pipe(
              HttpClientRequest.bodyUint8Array(bytes, "application/octet-stream"),
            ),
          ),
          (response) =>
            response.status === 201
              ? response.json.pipe(Effect.flatMap(decodeStored), Effect.mapError(notReached))
              : refusalOf(response),
        ),
      ),
    read: (id) =>
      answeredInTime(
        Effect.flatMap(sent(HttpClientRequest.get(`${images}/${id}`)), (response) => {
          if (response.status !== 200) {
            return refusalOf(response);
          }
          const type = response.headers["content-type"];
          return isImageType(type)
            ? response.arrayBuffer.pipe(
                Effect.map((bytes) => new Blob([bytes], { type })),
                Effect.mapError(notReached),
              )
            : Effect.fail(notReached({ message: `The Host served an image as ${String(type)}.` }));
        }),
      ),
  };
};
