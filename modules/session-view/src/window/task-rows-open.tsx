import { useAtom } from "@effect/atom-react";
import type { SessionItemId } from "@dm-bench/core/shapes";
import { Atom } from "effect/reactivity";
import { createContext, useContext, useState } from "react";

export const OpenTaskRows = createContext<Atom.Writable<ReadonlySet<SessionItemId>> | null>(null);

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
