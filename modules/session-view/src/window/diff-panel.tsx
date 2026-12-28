import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { text } from "@dm-bench/core/texts";
import type {
  ChangedTurn,
  FileLines,
  HarnessDescription,
  TurnChanges,
  TurnId,
} from "@dm-bench/core/shapes";
import { Button } from "@dm-bench/ui/button";
import { ErrorBoundary } from "@dm-bench/ui/error-boundary";
import { XIcon } from "@dm-bench/ui/icons";
import { AsyncResult } from "effect/reactivity";
import type { Atom } from "effect/reactivity";

import type { PanelAt, SessionAtoms } from "../client.ts";
import { DiffPanelFile } from "./diff-panel-file.tsx";
import { TurnPick } from "./turn-pick.tsx";

export type ChangeLinesAtom = ReturnType<SessionAtoms["changeLines"]>;

type NotRead =
  ChangeLinesAtom extends Atom.Atom<AsyncResult.AsyncResult<unknown, infer E>> ? E : never;

const notReadText = (why: NotRead | undefined): string => {
  switch (why?._tag) {
    case "ChangesUnavailable":
    case "SessionNotFound":
      return text("session.changes.unavailable");
    case "AccessRefused":
      return text("problem.hostRefused", { detail: why.message });
    case "RpcClientError":
    case undefined:
      return text("session.changes.unreachable");
  }
};

const failureOf = (result: AsyncResult.Failure<unknown, NotRead>): NotRead | undefined => {
  const failure = result.cause.reasons.find((reason) => reason._tag === "Fail");
  return failure?._tag === "Fail" ? failure.error : undefined;
};

const PanelStatus = ({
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
    return <PanelStatus>{text("session.changes.loading")}</PanelStatus>;
  }
  if (AsyncResult.isFailure(result)) {
    return <PanelStatus onRetry={retry}>{notReadText(failureOf(result))}</PanelStatus>;
  }
  const byPath = new Map<string, FileLines>(result.value.files.map((file) => [file.path, file]));
  return (
    <div
      key={at.openings}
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
 * The diff panel: its head, which reads "Changes", picks another of the Session's Turns that
 * changed files and closes it, over one part per file the Turn changed, each with the lines
 * the Host answers for it. It sits behind a fault boundary of its own (ADR 0031), whose
 * "Close" closes it.
 */
export const DiffPanel = ({
  at,
  changes,
  lines,
  turns,
  harness,
  onPick,
  onClose,
}: {
  readonly at: PanelAt;
  readonly changes: TurnChanges;
  readonly lines: ChangeLinesAtom;
  /** The Session's Turns that changed files, which the pick lists. */
  readonly turns: ReadonlyArray<ChangedTurn>;
  readonly harness: HarnessDescription | null;
  readonly onPick: (turn: TurnId) => void;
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
        <h2 className="shrink-0 text-sm font-medium">{text("session.changes.panel")}</h2>
        {turns.length === 0 ? null : (
          <TurnPick turns={turns} at={at.turnId} harness={harness} onPick={onPick} />
        )}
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
