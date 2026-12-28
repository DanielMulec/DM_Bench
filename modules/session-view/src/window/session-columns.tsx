import { useAtom, useAtomValue } from "@effect/atom-react";
import { text } from "@dm-bench/core/texts";
import type { HarnessDescription, Turn } from "@dm-bench/core/shapes";
import { Sheet } from "@dm-bench/ui/sheet";
import { AsyncResult } from "effect/reactivity";
import type { ReactNode } from "react";

import type { PanelAt, PanelOpening, SessionAtoms } from "../client.ts";
import { ChangesControl } from "./changes-control.tsx";
import { DiffPanel } from "./diff-panel.tsx";
import { useWideWindow } from "./wide-window.ts";

/** Where the diff panel stands once it is opened at `opening`: each opening draws its parts anew. */
export const openedAt =
  (opening: PanelOpening) =>
  (was: PanelAt | null): PanelAt => ({ ...opening, openings: (was?.openings ?? 0) + 1 });

/**
 * The session view's two columns in the main area's Slot, as Variant A draws them: the
 * Session's, with its head atop and the "Changes" control at the head's right end, and, while
 * the diff panel is open at a Turn with a list of changes, the panel's on the right, of full
 * height, so that its head stands level with the Session's; in a Window narrower than 1,100
 * pixels, the panel is a sheet over the main area instead.
 */
export const SessionColumns = ({
  head,
  atoms,
  turns,
  harness,
  children,
}: {
  readonly head: ReactNode;
  readonly atoms: SessionAtoms;
  /** The Session's Turns as the session view holds them. */
  readonly turns: ReadonlyArray<Turn>;
  readonly harness: HarnessDescription | null;
  readonly children: ReactNode;
}) => {
  const [at, setAt] = useAtom(atoms.panel);
  const listed = AsyncResult.getOrElse(useAtomValue(atoms.changedTurns), () => undefined);
  const wide = useWideWindow();
  const changes =
    at === null ? null : (turns.find((turn) => turn.id === at.turnId)?.changes ?? null);
  const close = () => setAt(null);
  const panel =
    at === null || changes === null ? null : (
      <DiffPanel
        at={at}
        changes={changes}
        lines={atoms.changeLines(at.turnId)}
        turns={listed?.turns ?? []}
        harness={harness}
        onPick={(turnId) => setAt(openedAt({ turnId, file: null }))}
        onClose={close}
      />
    );
  const newest = listed?.turns.at(-1);
  const toggle = () => {
    if (panel !== null) {
      close();
    } else if (newest !== undefined) {
      setAt(openedAt({ turnId: newest.id, file: null }));
    }
  };
  return (
    <div className="flex h-full min-h-0">
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-12 shrink-0 items-center pr-4 max-md:pr-3">
          <div className="min-w-0 flex-1">{head}</div>
          <ChangesControl listed={listed} pressed={panel !== null} onToggle={toggle} />
        </div>
        {children}
      </div>
      {wide ? (
        panel === null ? null : (
          <aside
            aria-label={text("session.changes.panel")}
            className="w-[42vw] max-w-[46rem] shrink-0 border-l bg-panel"
          >
            {panel}
          </aside>
        )
      ) : (
        <Sheet
          open={panel !== null}
          onClose={close}
          title={text("session.changes.panel")}
          description={text("session.changes.sheet")}
          className="bg-panel"
        >
          {panel}
        </Sheet>
      )}
    </div>
  );
};
