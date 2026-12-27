import { text } from "@dm-bench/core/texts";
import type { Turn, TurnId } from "@dm-bench/core/shapes";
import type { ReactNode } from "react";

import type { PanelAt } from "../client.ts";
import { DiffPanel } from "./diff-panel.tsx";
import type { ChangeLinesAtom } from "./diff-panel.tsx";

/**
 * The session view's two columns in the main area's Slot, as Variant A draws them: the
 * Session's, with its head atop, and, while the diff panel is open at a Turn with a list of
 * changes, the panel's on the right, of full height, so that its head stands level with the
 * Session's.
 */
export const SessionColumns = ({
  head,
  at,
  turns,
  linesOf,
  onClose,
  children,
}: {
  readonly head: ReactNode;
  readonly at: PanelAt | null;
  readonly turns: ReadonlyArray<Turn>;
  readonly linesOf: (turnId: TurnId) => ChangeLinesAtom;
  readonly onClose: () => void;
  readonly children: ReactNode;
}) => {
  const changes =
    at === null ? null : (turns.find((turn) => turn.id === at.turnId)?.changes ?? null);
  return (
    <div className="flex h-full min-h-0">
      <div className="flex min-w-0 flex-1 flex-col">
        {head}
        {children}
      </div>
      {at === null || changes === null ? null : (
        <aside
          aria-label={text("session.changes.panel")}
          className="w-[42vw] max-w-[46rem] shrink-0 border-l bg-panel"
        >
          <DiffPanel at={at} changes={changes} lines={linesOf(at.turnId)} onClose={onClose} />
        </aside>
      )}
    </div>
  );
};
