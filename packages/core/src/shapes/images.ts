import { Schema } from "effect";

const hostMadeId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

/**
 * The id of an image the Host stored, which the Host made: opaque to a Client, and never a path.
 */
export const ImageId = Schema.String.check(
  Schema.makeFilter((id: string) => hostMadeId.test(id) || "an image's id is one the Host made"),
).pipe(Schema.brand("ImageId"));
export type ImageId = typeof ImageId.Type;

export const isImageId = Schema.is(ImageId);

/** The types of image DM Bench takes, each told by the file's first bytes, never by its name. */
export const ImageType = Schema.Literals(["image/png", "image/jpeg", "image/gif", "image/webp"]);
export type ImageType = typeof ImageType.Type;

/** An image the Host stored: its id, its type as its bytes tell it, and its size in bytes. */
export class StoredImage extends Schema.Class<StoredImage, { readonly brand: unique symbol }>(
  "StoredImage",
)({
  id: ImageId,
  type: ImageType,
  size: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
}) {}

const mebibyte = 1024 * 1024;

/** The limits of images, checked in the session view and again at the Host. */
export const imageLimits = {
  bytesPerImage: 10 * mebibyte,
  imagesPerMessage: 20,
  bytesPerMessage: 80 * mebibyte,
} as const;

const startsWith = (bytes: Uint8Array, at: number, expected: ReadonlyArray<number>): boolean =>
  expected.every((byte, place) => bytes[at + place] === byte);

const ascii = (text: string): ReadonlyArray<number> =>
  Array.from(text, (character) => character.charCodeAt(0));

// The signatures of each format's first bytes: PNG (https://www.w3.org/TR/png-3/#5PNG-file-signature),
// JPEG's start of image marker followed by a marker (ITU-T T.81, B.1.1.3), GIF87a and GIF89a
// (https://www.w3.org/Graphics/GIF/spec-gif89a.txt, section 17), and WebP's RIFF container
// (https://www.rfc-editor.org/rfc/rfc9649#section-2.5).
const signatures: ReadonlyArray<readonly [ImageType, (bytes: Uint8Array) => boolean]> = [
  ["image/png", (bytes) => startsWith(bytes, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
  ["image/jpeg", (bytes) => startsWith(bytes, 0, [0xff, 0xd8, 0xff])],
  [
    "image/gif",
    (bytes) => startsWith(bytes, 0, ascii("GIF87a")) || startsWith(bytes, 0, ascii("GIF89a")),
  ],
  [
    "image/webp",
    (bytes) => startsWith(bytes, 0, ascii("RIFF")) && startsWith(bytes, 8, ascii("WEBP")),
  ],
];

/** How many of a file's first bytes `imageTypeOf` reads. */
export const imageSignatureLength = 12;

/** The type of image a file's first bytes tell, or null for one DM Bench does not take. */
export const imageTypeOf = (firstBytes: Uint8Array): ImageType | null =>
  signatures.find(([, matches]) => matches(firstBytes))?.[0] ?? null;

/** The path on the Host's port where an image is stored, and under which each is read by its id. */
export const imagesPath = "/images";

/**
 * The body of the Host's answer to an image it did not store or serve, with why: the request
 * had no valid access, the file is of a type DM Bench does not take, it passes 10 MiB, or no
 * image has that id.
 */
export const ImageRefusal = Schema.Literals([
  "accessRefused",
  "typeNotTaken",
  "tooLarge",
  "notFound",
]);
export type ImageRefusal = typeof ImageRefusal.Type;

/** What the Host answers when it does not store or serve an image. */
export const ImageRefused = Schema.Struct({ reason: ImageRefusal, message: Schema.String });
export type ImageRefused = typeof ImageRefused.Type;
