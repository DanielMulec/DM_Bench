import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { text } from "@dm-bench/core/texts";
import type { FileLines, TurnChangeLines, TurnChanges } from "@dm-bench/core/shapes";
import { Button } from "@dm-bench/ui/button";
import { ErrorBoundary } from "@dm-bench/ui/error-boundary";
import { XIcon } from "@dm-bench/ui/icons";
import { AsyncResult } from "effect/reactivity";
import type { Atom } from "effect/reactivity";

import type { PanelAt } from "../client.ts";
import { DiffPanelFile } from "./diff-panel-file.tsx";

/** The Host's answer for a Turn's lines, as the session view asks for it. */
export type ChangeLinesAtom = Atom.Atom<
  AsyncResult.AsyncResult<TurnChangeLines, { readonly _tag: string }>
>;

const notReadText = (result: AsyncResult.Failure<unknown, { readonly _tag: string }>) => {
  const failure = result.cause.reasons.find((reason) => reason._tag === "Fail");
  const tag = failure?._tag === "Fail" ? failure.error._tag : undefined;
  return tag === "ChangesUnavailable" || tag === "SessionNotFound"
    ? text("session.changes.unavailable")
    : text("session.changes.unreachable");
};

const InPanelsPlace = ({
  children,
  onRetry,
}: {
  readonly children: string;
  readonly onRetry?: () => void;
}) => (
  <div
    role={onRetry === undefined ? "status" : "alert"}
    className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center text-sm text-pretty text-muted-foreground"
  >
    <p>{children}</p>
    {onRetry === undefined ? null : (
      <Button variant="outline" size="sm" onClick={onRetry}>
        {text("session.changes.tryAgain")}
      </Button>
    )}
  </div>
);

const filesInOrder = (changes: TurnChanges, first: string | null) =>
  first === null
    ? changes.files
    : [...changes.files].sort((a, b) => Number(b.path === first) - Number(a.path === first));

const PanelBody = ({
  at,
  changes,
  lines,
}: {
  readonly at: PanelAt;
  readonly changes: TurnChanges;
  readonly lines: ChangeLinesAtom;
}) => {
  const result = useAtomValue(lines);
  const retry = useAtomRefresh(lines);
  if (result.waiting || AsyncResult.isInitial(result)) {
    return <InPanelsPlace>{text("session.changes.loading")}</InPanelsPlace>;
  }
  if (AsyncResult.isFailure(result)) {
    return <InPanelsPlace onRetry={retry}>{notReadText(result)}</InPanelsPlace>;
  }
  const byPath = new Map<string, FileLines>(result.value.files.map((file) => [file.path, file]));
  return (
    <div
      key={`${at.turnId} ${at.file ?? ""}`}
      className="min-h-0 flex-1 overflow-y-auto overscroll-contain [scrollbar-width:thin]"
    >
      {filesInOrder(changes, at.file).map((file) => (
        <DiffPanelFile
          key={file.path}
          file={file}
          lines={byPath.get(file.path)}
          openAtFirst={at.file === null || file.path === at.file}
        />
      ))}
    </div>
  );
};

/**
 * The diff panel: its head, which reads "Changes" and closes it, over one part per file the
 * Turn changed, each with the lines the Host answers for it. It sits behind a fault boundary
 * of its own (ADR 0031), whose "Close" closes it.
 */
export const DiffPanel = ({
  at,
  changes,
  lines,
  onClose,
}: {
  readonly at: PanelAt;
  readonly changes: TurnChanges;
  readonly lines: ChangeLinesAtom;
  readonly onClose: () => void;
}) => (
  <ErrorBoundary
    surface="diffPanel"
    message={text("fault.diffPanel")}
    detail={text("fault.goesOn")}
    retry={text("fault.retry")}
    close={{ label: text("fault.close"), onClose }}
    className="h-full"
  >
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-12 shrink-0 items-center gap-2 border-b pr-2 pl-4">
        <h2 className="text-sm font-medium">{text("session.changes.panel")}</h2>
        <Button
          variant="ghost"
          size="icon-sm"
          className="ml-auto max-md:size-10"
          aria-label={text("session.changes.close")}
          title={text("session.changes.close")}
          onClick={onClose}
        >
          <XIcon />
        </Button>
      </div>
      <PanelBody at={at} changes={changes} lines={lines} />
    </div>
  </ErrorBoundary>
);
