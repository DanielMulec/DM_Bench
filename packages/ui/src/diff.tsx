/**
 * The changes to one file, as variant A of the session view's prototype draws them: each line
 * with its number, a sign in the colour of an added or a removed line, and a tint of that
 * colour behind it, its code coloured by the file's language; a mark between two runs of
 * lines, and after the last when lines were left off. A long change shows its first lines and
 * opens the rest on demand. The words of its button come from whoever draws it, since this
 * library holds no text.
 */
import { memo, useMemo, useState } from "react";

import { Button } from "./button.tsx";
import { cn } from "./class-names.ts";
import { codeTokens, languageOfPath } from "./highlight.ts";
import type { CodeToken } from "./highlight.ts";

/** One line of a change: kept as it was, added, or removed. */
interface DiffLine {
  readonly sign: " " | "+" | "-";
  readonly text: string;
}

/**
 * One run of lines, with the number of its first line in the file before and after the
 * change; null when where the run stands is not known, which draws no numbers.
 */
export interface DiffHunk {
  readonly oldStart: number | null;
  readonly newStart: number | null;
  readonly lines: ReadonlyArray<DiffLine>;
}

// The signs as they show: a true minus for a removed line.
const shownSign = { " ": " ", "+": "+", "-": "−" } as const;

// The mark between two runs of lines, and after the last when lines were left off.
const gap = "⋯";

// Whether the run's lines show their numbers.
const isNumbered = (hunk: DiffHunk | undefined): boolean =>
  hunk !== undefined && hunk.oldStart !== null && hunk.newStart !== null;

// The mark stands under the lines' text, past the column of their numbers when they show.
const Gap = ({ numbered }: { readonly numbered: boolean }) => (
  <div
    data-slot="diff-gap"
    className={cn("my-1 text-muted-foreground/50 select-none", numbered ? "pl-13" : "pl-4")}
  >
    {gap}
  </div>
);

// The number of each line of the run: a removed line's in the file before the change, any
// other's in the file after it.
const numbersOf = (hunk: DiffHunk): ReadonlyArray<number> => {
  const numbers: Array<number> = [];
  let before = hunk.oldStart ?? 0;
  let after = hunk.newStart ?? 0;
  for (const line of hunk.lines) {
    numbers.push(line.sign === "-" ? before : after);
    if (line.sign !== "+") {
      before++;
    }
    if (line.sign !== "-") {
      after++;
    }
  }
  return numbers;
};

// How many lines of each run show, when `shown` lines of the change show: none of a run
// past them.
const limitsOf = (hunks: ReadonlyArray<DiffHunk>, shown: number): ReadonlyArray<number> => {
  const limits: Array<number> = [];
  let left = shown;
  for (const hunk of hunks) {
    limits.push(left);
    left -= hunk.lines.length;
  }
  return limits;
};

/**
 * The colours of each line of the run, each side coloured as the code it is part of: a removed
 * line among the lines before the change, any other among the lines after it.
 */
const rowTokens = (
  hunk: DiffHunk,
  language: string | undefined,
): ReadonlyArray<ReadonlyArray<CodeToken> | undefined> => {
  const sideOf = (dropped: DiffLine["sign"]) =>
    codeTokens(
      hunk.lines
        .filter((line) => line.sign !== dropped)
        .map((line) => line.text)
        .join("\n"),
      language,
    );
  const before = sideOf("+");
  const after = sideOf("-");
  let old = 0;
  let next = 0;
  return hunk.lines.map((line) => {
    if (line.sign === "-") {
      return before[old++];
    }
    old += line.sign === " " ? 1 : 0;
    return after[next++];
  });
};

const HunkLines = memo(function HunkLines({
  hunk,
  language,
  limit,
}: {
  readonly hunk: DiffHunk;
  readonly language: string | undefined;
  readonly limit: number;
}) {
  const colours = useMemo(() => rowTokens(hunk, language), [hunk, language]);
  const numbered = isNumbered(hunk);
  const numbers = numbersOf(hunk);
  return hunk.lines.slice(0, limit).map((line, index) => {
    const number = numbers[index];
    return (
      // Lines have no identity beyond their place.
      <div
        key={index}
        data-slot="diff-line"
        data-sign={line.sign}
        className={cn(
          "flex",
          line.sign === "+" && "bg-added/13",
          line.sign === "-" && "bg-removed/13",
        )}
      >
        {numbered ? (
          <span className="w-9 shrink-0 pr-2 text-right text-muted-foreground/60 tabular-nums select-none">
            {number}
          </span>
        ) : null}
        <span
          className={cn(
            "w-4 shrink-0 select-none",
            numbered ? null : "pl-1",
            line.sign === "+" && "text-added",
            line.sign === "-" && "text-removed",
          )}
        >
          {shownSign[line.sign]}
        </span>
        <span className="pr-4">
          {colours[index]?.map((token, at) => (
            <span key={at} style={token.style}>
              {token.text}
            </span>
          )) ?? line.text}
        </span>
      </div>
    );
  });
});

/**
 * The lines of a change to the file at `path`. `lines` limits how many show until the button
 * that `showAll` names, given the count of all lines, opens the rest, and `showLess` closes
 * them again; `cut` marks lines left off after the last run.
 */
export const Diff = memo(function Diff({
  hunks,
  path,
  lines = Infinity,
  cut = false,
  showAll,
  showLess,
  className,
}: {
  readonly hunks: ReadonlyArray<DiffHunk>;
  readonly path: string;
  readonly lines?: number;
  readonly cut?: boolean;
  readonly showAll: (lines: number) => string;
  readonly showLess: string;
  readonly className?: string;
}) {
  const [all, setAll] = useState(false);
  const total = hunks.reduce((sum, hunk) => sum + hunk.lines.length, 0);
  const shortened = !all && total > lines + 4;
  const language = languageOfPath(path);
  const limits = limitsOf(hunks, shortened ? lines : Infinity);
  return (
    <div data-slot="diff" className={cn("min-w-0", className)}>
      <div className="overflow-x-auto overscroll-x-contain [scrollbar-width:thin]">
        <pre className="w-max min-w-full py-1.5 font-mono text-xs leading-5" dir="ltr">
          {hunks.map((hunk, index) => {
            const limit = limits[index] ?? 0;
            if (limit <= 0) {
              return null;
            }
            return (
              // A run of lines has no identity beyond its place.
              <div key={index}>
                {index > 0 ? <Gap numbered={isNumbered(hunk)} /> : null}
                <HunkLines hunk={hunk} language={language} limit={limit} />
              </div>
            );
          })}
          {cut && !shortened ? <Gap numbered={isNumbered(hunks.at(-1))} /> : null}
        </pre>
      </div>
      {shortened || all ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-8 w-full rounded-t-none text-xs text-muted-foreground"
          onClick={() => setAll(!all)}
        >
          {all ? showLess : showAll(total)}
        </Button>
      ) : null}
    </div>
  );
});

/** How many lines a change adds, and removes when it removes any, in their colours. */
const LineCounts = ({
  added,
  removed,
  className,
}: {
  readonly added: number;
  readonly removed: number;
  readonly className?: string;
}) => (
  <span
    data-slot="line-counts"
    className={cn("shrink-0 font-mono text-xs tabular-nums", className)}
  >
    <span className="text-added">
      {shownSign["+"]}
      {added}
    </span>
    {removed > 0 ? (
      <span className="ml-1.5 text-removed">
        {shownSign["-"]}
        {removed}
      </span>
    ) : null}
  </span>
);

/**
 * A change to one file in a frame: the file's path with how many lines the whole change adds
 * and removes, which a change cut short counts in full, over its lines, which scroll when
 * there are many, and below them what `note` says of the change.
 */
export const FileDiff = ({
  hunks,
  path,
  added,
  removed,
  note,
  className,
  ...props
}: Omit<Parameters<typeof Diff>[0], "className"> & {
  readonly added: number;
  readonly removed: number;
  readonly note?: string | undefined;
  readonly className?: string;
}) => {
  return (
    <div
      data-slot="file-diff"
      className={cn("min-w-0 overflow-hidden rounded-lg border bg-background/60", className)}
    >
      <div className="flex items-center gap-2 border-b px-3 py-1.5 font-mono text-xs text-muted-foreground">
        <span className="min-w-0 truncate">{path}</span>
        <LineCounts className="ml-auto" added={added} removed={removed} />
      </div>
      <Diff {...props} hunks={hunks} path={path} className="max-h-[34dvh] overflow-y-auto" />
      {note === undefined ? null : (
        <p className="border-t px-3 py-1.5 text-xs text-muted-foreground">{note}</p>
      )}
    </div>
  );
};
