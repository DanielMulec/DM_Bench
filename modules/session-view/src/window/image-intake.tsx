import { useAtomSet } from "@effect/atom-react";
import type { HarnessDescription } from "@dm-bench/core/shapes";
import type { ClipboardEvent, DragEvent, ReactNode } from "react";

import { refusedWithoutImages } from "../client.ts";
import type { SessionAtoms } from "../client.ts";

const carriesFiles = (data: DataTransfer | null): boolean => data?.types.includes("Files") === true;

const allowDrop = (event: DragEvent<HTMLDivElement>) => {
  if (carriesFiles(event.dataTransfer)) {
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
  }
};

const filesOf = (data: DataTransfer | null): ReadonlyArray<File> => [...(data?.files ?? [])];

/** How images come into the message box, beside `+`: `take` for the files a paste or a drop brought. */
export interface ImageIntake {
  /**
   * Attaches the files where the Harness takes images, each checked as a pick through `+` is,
   * and else refuses each with that reason, shown above the message box.
   */
  readonly take: (files: ReadonlyArray<File>) => void;
  /**
   * Takes a paste's files into the message box; its text, also beside files, pastes as before,
   * and a paste of files alone pastes nothing else.
   */
  readonly onPaste: (event: ClipboardEvent<HTMLTextAreaElement>) => void;
}

/** How the Session's message box takes the files of a paste or a drop. */
export const useImageIntake = (
  atoms: SessionAtoms,
  harness: HarnessDescription | null,
): ImageIntake => {
  const attach = useAtomSet(atoms.attach);
  const setRefused = useAtomSet(atoms.refusedFiles);
  const take = (files: ReadonlyArray<File>) => {
    if (files.length === 0) {
      return;
    }
    if (harness?.capabilities.includes("images") === true) {
      attach(files);
    } else {
      setRefused(refusedWithoutImages(files));
    }
  };
  return {
    take,
    onPaste: (event) => {
      const files = filesOf(event.clipboardData);
      if (files.length > 0 && event.clipboardData.getData("text/plain") === "") {
        event.preventDefault();
      }
      take(files);
    },
  };
};

/**
 * The main area as a place to drop files: a drop of files anywhere on it hands them to
 * `onDrop`, and the page does not open them in its place. A drag without files, as of text
 * into the message box, goes on as the page does it.
 */
export const ImageDropArea = ({
  onDrop,
  children,
}: {
  readonly onDrop: (files: ReadonlyArray<File>) => void;
  readonly children: ReactNode;
}) => (
  <div
    data-drop-images=""
    className="contents"
    onDragEnter={allowDrop}
    onDragOver={allowDrop}
    onDrop={(event) => {
      if (carriesFiles(event.dataTransfer)) {
        event.preventDefault();
        onDrop(filesOf(event.dataTransfer));
      }
    }}
  >
    {children}
  </div>
);
