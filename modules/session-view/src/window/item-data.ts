import type { SessionItem } from "@dm-bench/core/shapes";

/**
 * What the attributes of a drawn Session Item say: which item, of which kind, and the
 * subagent it is from.
 */
export const itemData = (item: SessionItem) => ({
  "data-item-id": item.id,
  "data-kind": item.content._tag,
  ...(item.subagent === null ? null : { "data-subagent": item.subagent.id }),
});
