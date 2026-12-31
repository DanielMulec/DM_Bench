import type { HeldRecord } from "@dm-bench/core/client";
import { AsyncResult } from "effect/reactivity";
import type { Atom, AtomRegistry } from "effect/reactivity";

export type RecordAtom = Atom.Atom<AsyncResult.AsyncResult<HeldRecord, unknown>>;

/** The Session Record as the Window holds it now, or undefined while it holds none. */
export const heldRecordOf = (
  registry: AtomRegistry.AtomRegistry,
  record: RecordAtom,
): HeldRecord | undefined => AsyncResult.getOrElse(registry.get(record), () => undefined);
