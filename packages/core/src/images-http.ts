import { ByteSize, Effect, Option, Schema } from "effect";
import { NodeHttpServerRequest } from "@effect/platform-node";
import { HttpIncomingMessage, HttpServerResponse } from "effect/http";
import type { HttpServerRequest } from "effect/http";

import { accessHeader, imageLimits, imagesPath, StoredImage } from "./shapes.ts";
import type { ImageRefused } from "./shapes.ts";
import type { StoredImages } from "./stored-images.ts";

// The answers that let a page of any origin store and read images with the access header
// (https://fetch.spec.whatwg.org/#http-cors-protocol). What guards the images is the access on
// every request, never the origin.
const crossOrigin = { "access-control-allow-origin": "*" } as const;

const preflightAnswer = HttpServerResponse.empty({
  status: 204,
  headers: {
    ...crossOrigin,
    "access-control-allow-methods": "GET, POST",
    "access-control-allow-headers": `${accessHeader}, content-type`,
    "access-control-max-age": "600",
  },
});

const refused = (status: number, refusal: ImageRefused) =>
  HttpServerResponse.jsonUnsafe(refusal, { status, headers: crossOrigin });

const accessRefused = refused(401, {
  reason: "accessRefused",
  message: "The request has no valid access.",
});

const notFound = refused(404, { reason: "notFound", message: "The Host has no such image." });

const tooLarge = refused(413, { reason: "tooLarge", message: "An image is 10 MiB at most." });

const encodeStored = Schema.encodeSync(StoredImage);

const declaredLength = (request: HttpServerRequest.HttpServerRequest): number | undefined => {
  const header = request.headers["content-length"];
  return header === undefined || !/^\d+$/u.test(header) ? undefined : Number(header);
};

const storeFrom = Effect.fnUntraced(function* (
  request: HttpServerRequest.HttpServerRequest,
  images: StoredImages["Service"],
) {
  if ((declaredLength(request) ?? 0) > imageLimits.bytesPerImage) {
    return tooLarge;
  }
  const body = yield* request.arrayBuffer.pipe(
    Effect.provideService(
      HttpIncomingMessage.MaxBodySize,
      ByteSize.bytes(imageLimits.bytesPerImage),
    ),
    Effect.option,
  );
  if (Option.isNone(body)) {
    return tooLarge;
  }
  return yield* images.store(new Uint8Array(body.value)).pipe(
    Effect.map((image) =>
      HttpServerResponse.jsonUnsafe(encodeStored(image), { status: 201, headers: crossOrigin }),
    ),
    Effect.catchTag("ImageNotStored", (notStored) =>
      Effect.succeed(
        refused(notStored.reason === "tooLarge" ? 413 : 415, {
          reason: notStored.reason,
          message: notStored.message,
        }),
      ),
    ),
  );
});

const serve = (id: string, images: StoredImages["Service"]) =>
  Effect.map(
    images.read(id),
    Option.match({
      onNone: () => notFound,
      onSome: ({ bytes, type }) =>
        HttpServerResponse.uint8Array(bytes, {
          contentType: type,
          headers: { ...crossOrigin, "x-content-type-options": "nosniff" },
        }),
    }),
  );

/**
 * The path of a request as the Client wrote it, before any `..` is resolved, without its query,
 * also where the Client wrote its target whole, with a scheme and a host
 * (https://www.rfc-editor.org/rfc/rfc9112#section-3.2.2).
 */
export const pathAsWritten = (request: HttpServerRequest.HttpServerRequest): string => {
  const target = NodeHttpServerRequest.toIncomingMessage(request).url ?? request.url;
  return target.replace(/^https?:\/\/[^/?#]*/iu, "").split("?")[0] ?? "";
};

export const isImagesPath = (pathname: string): boolean =>
  pathname === imagesPath || pathname.startsWith(`${imagesPath}/`);

/**
 * Answers the two HTTP requests on images: `POST /images` stores the body as an image and
 * answers with its id, type and size; `GET /images/<id>` serves the image with that id, under
 * the type the Host told from its bytes. Each is refused without valid access in the access
 * header before anything is read or written. A browser's cross-origin check is answered for
 * any origin, letting the access header through, and carries no access. A path, as written,
 * that is not an id the Host made is refused as no such image.
 */
export const answerImages = (
  request: HttpServerRequest.HttpServerRequest,
  pathname: string,
  accessFits: (presented: string | undefined) => boolean,
  images: StoredImages["Service"],
) => {
  if (request.method === "OPTIONS") {
    return Effect.succeed(preflightAnswer);
  }
  if (!accessFits(request.headers[accessHeader])) {
    return Effect.succeed(accessRefused);
  }
  if (request.method === "POST" && pathname === imagesPath) {
    return storeFrom(request, images);
  }
  if (request.method === "GET" && pathname.startsWith(`${imagesPath}/`)) {
    return serve(pathname.slice(imagesPath.length + 1), images);
  }
  return Effect.succeed(
    HttpServerResponse.empty({ status: 405, headers: { ...crossOrigin, allow: "GET, POST" } }),
  );
};
