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

const shownSign = { " ": " ", "+": "+", "-": "−" } as const;

const gapMark = "⋯";

const isNumbered = (hunk: DiffHunk | undefined): boolean =>
  hunk !== undefined && hunk.oldStart !== null && hunk.newStart !== null;

const Gap = ({ numbered }: { readonly numbered: boolean }) => (
  <div
    data-slot="diff-gap"
    className={cn("my-1 text-muted-foreground/50 select-none", numbered ? "pl-13" : "pl-4")}
  >
    {gapMark}
  </div>
);

const lineNumbersOf = (hunk: DiffHunk): ReadonlyArray<number> => {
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

const shownLinesOfEachHunk = (
  hunks: ReadonlyArray<DiffHunk>,
  shown: number,
): ReadonlyArray<number> => {
  const limits: Array<number> = [];
  let left = shown;
  for (const hunk of hunks) {
    limits.push(left);
    left -= hunk.lines.length;
  }
  return limits;
};

const tokensOfSide = (hunk: DiffHunk, side: "before" | "after", language: string | undefined) =>
  codeTokens(
    hunk.lines
      .filter((line) => line.sign !== (side === "before" ? "+" : "-"))
      .map((line) => line.text)
      .join("\n"),
    language,
  );

const lineTokensColouredBySide = (
  hunk: DiffHunk,
  language: string | undefined,
): ReadonlyArray<ReadonlyArray<CodeToken> | undefined> => {
  const before = tokensOfSide(hunk, "before", language);
  const after = tokensOfSide(hunk, "after", language);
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
  const colours = useMemo(() => lineTokensColouredBySide(hunk, language), [hunk, language]);
  const numbered = isNumbered(hunk);
  const numbers = lineNumbersOf(hunk);
  return hunk.lines.slice(0, limit).map((line, index) => {
    const number = numbers[index];
    return (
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
 * The changes to one file, as Variant A draws them: each line with its number, a sign in the
 * colour of an added or a removed line, and a tint of that colour behind it, its code coloured
 * by the file's language; a mark between two runs of lines, and after the last when lines were
 * left off. The words of its button come from whoever draws it, since this library holds no
 * text.
 *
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
  const limits = shownLinesOfEachHunk(hunks, shortened ? lines : Infinity);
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
