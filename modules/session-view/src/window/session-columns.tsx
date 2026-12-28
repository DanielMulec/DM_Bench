import { useAtom, useAtomValue } from "@effect/atom-react";
import type { HarnessDescription } from "@dm-bench/core/shapes";
import { AsyncResult } from "effect/reactivity";
import type { ReactNode } from "react";

import type { PanelAt, PanelOpening, SessionAtoms } from "../client.ts";
import { ChangesControl } from "./changes-control.tsx";
import { DiffPanel } from "./diff-panel.tsx";
import { DiffPanelPlace } from "./diff-panel-place.tsx";

/** Where the diff panel stands once opened at `opening`: each opening draws its parts anew. */
export const openedAt =
  (opening: PanelOpening) =>
  (was: PanelAt | null): PanelAt => ({ ...opening, openings: (was?.openings ?? 0) + 1 });

/**
 * The session view's two columns in the main area's Slot, as Variant A draws them: the
 * Session's, with its head atop and the "Changes" control at the head's right end, and, while
 * the diff panel is open, the panel's, which reads the Turn it shows from the Host.
 */
export const SessionColumns = ({
  head,
  atoms,
  harness,
  covered,
  children,
}: {
  readonly head: ReactNode;
  readonly atoms: SessionAtoms;
  readonly harness: HarnessDescription | null;
  readonly covered: boolean;
  readonly children: ReactNode;
}) => {
  const [at, setAt] = useAtom(atoms.panel);
  const listed = AsyncResult.getOrElse(useAtomValue(atoms.changedTurns), () => undefined);
  const close = () => setAt(null);
  const newest = listed?.turns.at(-1);
  const toggle = () => {
    if (at !== null) {
      close();
    } else if (newest !== undefined) {
      setAt(openedAt({ turnId: newest.id, file: null }));
    }
  };
  return (
    <div className="flex h-full min-h-0">
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-12 shrink-0 items-center pr-4 max-md:pr-3">
          <div className="min-w-0 flex-1 overflow-hidden">{head}</div>
          <ChangesControl listed={listed} pressed={at !== null} onToggle={toggle} />
        </div>
        {children}
      </div>
      <DiffPanelPlace at={at} covered={covered} onClose={close}>
        {(shown) => (
          <DiffPanel
            at={shown}
            lines={atoms.changeLines(shown.turnId)}
            turns={listed?.turns ?? []}
            harness={harness}
            onPick={(turnId) => setAt(openedAt({ turnId, file: null }))}
            onClose={close}
          />
        )}
      </DiffPanelPlace>
    </div>
  );
};
