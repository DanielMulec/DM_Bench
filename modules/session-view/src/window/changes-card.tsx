import { text } from "@dm-bench/core/texts";
import type { ChangedFile, TurnChanges } from "@dm-bench/core/shapes";
import { Button } from "@dm-bench/ui/button";
import { LineCounts } from "@dm-bench/ui/diff";
import { useState } from "react";

import { pathParts } from "./file-path.ts";

const filesBeforeShowMore = 4;

const markOf = (file: ChangedFile): string | null => {
  switch (file.change) {
    case "new":
      return text("session.changes.new");
    case "deleted":
      return text("session.changes.deleted");
    case "changed":
      return null;
  }
};

/** A file's path with its folder dimmed. */
export const FileName = ({ path }: { readonly path: string }) => {
  const { folder, name } = pathParts(path);
  return (
    <span className="min-w-0 truncate">
      <span className="text-muted-foreground">{folder}</span>
      {name}
    </span>
  );
};

/** What a file's counts show: its lines added and removed, or that it is binary. */
export const FileCounts = ({ file }: { readonly file: ChangedFile }) =>
  file.lines === null ? (
    <span className="ml-auto shrink-0 text-xs text-muted-foreground">
      {text("session.changes.binary")}
    </span>
  ) : (
    <LineCounts className="ml-auto" added={file.lines.added} removed={file.lines.removed} />
  );

const FileRow = ({ file, onOpen }: { readonly file: ChangedFile; readonly onOpen: () => void }) => {
  const mark = markOf(file);
  return (
    <li>
      <button
        type="button"
        onClick={onOpen}
        className="flex min-h-9 w-full items-center gap-2 px-3.5 text-left text-[13px] hover:bg-muted/50 max-md:min-h-11"
      >
        <FileName path={file.path} />
        {mark === null ? null : (
          <span className="shrink-0 text-xs text-muted-foreground">{mark}</span>
        )}
        <FileCounts file={file} />
      </button>
    </li>
  );
};

const NotListed = ({ count }: { readonly count: number }) => (
  <p className="flex min-h-9 items-center justify-center border-t px-3.5 text-xs text-muted-foreground">
    {count === 1
      ? text("session.changes.oneNotListed")
      : text("session.changes.notListed", { count: String(count) })}
  </p>
);

/**
 * The card of the files a Turn changed, under its answer: how many and the lines added and
 * removed over all of them, with "Show changes", which opens the diff panel at every file,
 * then the first four files, each of which opens it at that file, and the rest behind "Show N
 * more"; and last, when the Turn changed more files than its list holds, how many it does not
 * list.
 */
export const ChangesCard = ({
  changes,
  onOpen,
}: {
  readonly changes: TurnChanges;
  /** Opens the diff panel at the Turn, with that file first, or null for every file. */
  readonly onOpen: (file: string | null) => void;
}) => {
  const [all, setAll] = useState(false);
  const { files } = changes;
  const shown = all ? files : files.slice(0, filesBeforeShowMore);
  const head =
    changes.fileCount === 1
      ? text("session.changes.oneFile")
      : text("session.changes.files", { count: String(changes.fileCount) });
  return (
    <section aria-label={head} className="mt-3 mb-1 overflow-hidden rounded-xl border bg-card">
      <div className="flex min-h-12 items-center gap-2.5 px-3.5">
        <span className="text-sm font-medium">{head}</span>
        <LineCounts added={changes.added} removed={changes.removed} />
        <Button
          variant="outline"
          size="sm"
          className="ml-auto min-h-8"
          onClick={() => onOpen(null)}
        >
          {text("session.changes.show")}
        </Button>
      </div>
      <ul className="border-t py-1">
        {shown.map((file) => (
          <FileRow key={file.path} file={file} onOpen={() => onOpen(file.path)} />
        ))}
      </ul>
      {files.length > filesBeforeShowMore ? (
        <Button
          variant="ghost"
          size="sm"
          className="h-9 w-full rounded-t-none text-muted-foreground"
          onClick={() => setAll(!all)}
        >
          {all
            ? text("session.changes.showLess")
            : text("session.changes.showMore", {
                count: String(files.length - filesBeforeShowMore),
              })}
        </Button>
      ) : null}
      {changes.fileCount > files.length ? (
        <NotListed count={changes.fileCount - files.length} />
      ) : null}
    </section>
  );
};
