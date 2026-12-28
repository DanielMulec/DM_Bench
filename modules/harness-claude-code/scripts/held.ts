import type { SessionUpdate } from "@dm-bench/core/shapes";

/** What the Session's stream has delivered so far, by id. */
export const heldOf = (updates: ReadonlyArray<SessionUpdate>) => ({
  items: new Map(updates.flatMap((update) => update.items).map((item) => [item.id, item])),
  turns: new Map(updates.flatMap((update) => update.turns).map((turn) => [turn.id, turn])),
});
