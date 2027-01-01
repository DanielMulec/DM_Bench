import { text } from "@dm-bench/core/texts";

import type { FileRefusal, NotStored, RefusedFile } from "../client.ts";

const notStoredTexts = {
  typeNotTaken: "session.image.typeNotTaken",
  tooLarge: "session.image.tooLarge",
  accessRefused: "session.image.accessRefused",
  notFound: "session.image.notFound",
} as const;

export const notStoredText = (why: NotStored): string => {
  switch (why._tag) {
    case "Refused":
      return text(notStoredTexts[why.reason]);
    case "NotReached":
      return text("session.image.unreachable");
    case "Unreadable":
      return text("session.image.unreadable");
  }
};

const refusalTexts = {
  ...notStoredTexts,
  imagesNotTaken: "session.image.imagesNotTaken",
  tooMany: "session.image.tooMany",
  tooLargeTogether: "session.image.tooLargeTogether",
  unreadable: "session.image.unreadable",
} as const satisfies Record<FileRefusal, string>;

export const refusedFileText = ({ name, reason }: RefusedFile): string =>
  text("session.image.notAttached", { name, reason: text(refusalTexts[reason]) });
