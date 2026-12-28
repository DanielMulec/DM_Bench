import { useAtom } from "@effect/atom-react";
import type { SessionItemId } from "@dm-bench/core/shapes";
import { Atom } from "effect/reactivity";
import { createContext, useContext, useState } from "react";

/**
 * The Background Tasks of the shown Session whose rows are opened, so that a row stays opened as
 * it moves when its Turn ends; a row outside it keeps its own.
 */
export const OpenTaskRows = createContext<Atom.Writable<ReadonlySet<SessionItemId>> | null>(null);

/** Whether the row of the Background Task is opened, and the change of it. */
export const useTaskRowOpen = (
  task: SessionItemId,
): readonly [boolean, (open: boolean) => void] => {
  const shared = useContext(OpenTaskRows);
  const [own] = useState(() => Atom.make<ReadonlySet<SessionItemId>>(new Set<SessionItemId>()));
  const [opened, setOpened] = useAtom(shared ?? own);
  const setOpen = (open: boolean) =>
    setOpened((was) => {
      const next = new Set(was);
      if (open) {
        next.add(task);
      } else {
        next.delete(task);
      }
      return next;
    });
  return [opened.has(task), setOpen];
};
