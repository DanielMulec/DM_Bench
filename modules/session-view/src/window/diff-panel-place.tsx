import { text } from "@dm-bench/core/texts";
import { Sheet } from "@dm-bench/ui/sheet";
import { useState } from "react";
import type { ReactNode } from "react";

import type { PanelAt } from "../client.ts";
import { useWideWindow } from "./wide-window.ts";

/**
 * Where the diff panel stands while it is open at `at`, as Variant A draws it: in a Window at
 * least 1,100 pixels wide, the right column of the main area, of full height; in a narrower
 * one, a sheet over the main area in the sheet's own surface, which keeps showing the panel
 * where it last stood, and takes no input, while it slides out.
 */
export const DiffPanelPlace = ({
  at,
  onClose,
  children,
}: {
  readonly at: PanelAt | null;
  readonly onClose: () => void;
  /** The diff panel at a place it stands. */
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
      open={at !== null}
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
