import { text } from "@dm-bench/core/texts";
import { Sheet } from "@dm-bench/ui/sheet";
import { useState } from "react";
import type { ReactNode } from "react";

import type { PanelAt } from "../client.ts";
import { useWideWindow } from "./wide-window.ts";

/**
 * Where the diff panel stands while it is open at `at`: in a Window at least 1,100 pixels wide,
 * the right column of the main area; in a narrower one, a sheet over the main area, which keeps
 * showing the panel where it last stood, and takes no input, while it slides out.
 */
export const DiffPanelPlace = ({
  at,
  covered,
  onClose,
  children,
}: {
  readonly at: PanelAt | null;
  /** Whether the Settings page covers the view; the sheet stays closed while it does. */
  readonly covered: boolean;
  readonly onClose: () => void;
  readonly children: (at: PanelAt) => ReactNode;
}) => {
  const wide = useWideWindow();
  const [last, setLast] = useState(at);
  if (at !== null && at !== last) {
    setLast(at);
  }
  if (wide) {
    return at === null ? null : (
      <aside
        aria-label={text("session.changes.panel")}
        className="w-[42vw] max-w-[46rem] shrink-0 border-l bg-panel"
      >
        {children(at)}
      </aside>
    );
  }
  const shown = at ?? last;
  return (
    <Sheet
      open={at !== null && !covered}
      onClose={onClose}
      title={text("session.changes.panel")}
      description={text("session.changes.sheet")}
      className="[--panel:var(--popover)]"
    >
      {shown === null ? null : (
        <div inert={at === null} className="contents">
          {children(shown)}
        </div>
      )}
    </Sheet>
  );
};
