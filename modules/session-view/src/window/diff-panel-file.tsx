import { text } from "@dm-bench/core/texts";
import type { ChangedFile, FileLines } from "@dm-bench/core/shapes";
import { Diff } from "@dm-bench/ui/diff";
import { ChevronRightIcon } from "@dm-bench/ui/icons";
import { cn } from "@dm-bench/ui/class-names";
import { useState } from "react";

import { FileCounts } from "./changes-card.tsx";
import { pathParts } from "./file-path.ts";

const linesShownFolded = 90;

const Note = ({ children }: { readonly children: string }) => (
  <p className="border-t px-4 py-2.5 text-xs text-muted-foreground">{children}</p>
);

const FileBody = ({
  lines,
  path,
}: {
  readonly lines: FileLines | undefined;
  readonly path: string;
}) => {
  switch (lines?.held ?? "leftOut") {
    case "binary":
      return <Note>{text("session.changes.binaryFile")}</Note>;
    case "leftOut":
      return <Note>{text("session.changes.leftOut")}</Note>;
    case "whole":
    case "cut":
      return (
        <>
          <Diff
            hunks={lines?.hunks ?? []}
            path={path}
            lines={linesShownFolded}
            cut={lines?.held === "cut"}
            showAll={(count) => text("session.diff.showAll", { lines: String(count) })}
            showLess={text("session.diff.showLess")}
            className="border-t"
          />
          {lines?.held === "cut" ? <Note>{text("session.changes.cutFile")}</Note> : null}
        </>
      );
  }
};

/**
 * One file's part of the diff panel: a head with its folder dimmed, its name and its counts,
 * which folds the part and stays in sight while the part scrolls, over the file's lines.
 */
export const DiffPanelFile = ({
  file,
  lines,
  openAtFirst,
}: {
  readonly file: ChangedFile;
  /** The file's lines as the Host answered them; none when the answer holds no such file. */
  readonly lines: FileLines | undefined;
  readonly openAtFirst: boolean;
}) => {
  const [open, setOpen] = useState(openAtFirst);
  const { folder, name } = pathParts(file.path);
  return (
    <section aria-label={file.path} data-file={file.path} className="border-b">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="sticky top-0 z-10 flex min-h-10 w-full items-center gap-2 bg-panel px-4 text-left text-[13px] max-md:min-h-11"
      >
        <ChevronRightIcon
          aria-hidden
          className={cn(
            "size-3.5 shrink-0 opacity-60 transition-transform duration-150",
            open && "rotate-90",
          )}
        />
        <span className="min-w-0 truncate">
          <span className="text-muted-foreground">{folder}</span>
          {name}
        </span>
        <FileCounts file={file} />
      </button>
      {open ? <FileBody lines={lines} path={file.path} /> : null}
    </section>
  );
};
