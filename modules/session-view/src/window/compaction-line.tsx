import type { Compaction } from "@dm-bench/core/shapes";
import { text } from "@dm-bench/core/texts";

// A count of tokens as Variant A says it: `950`, `8.9k`, `24k`, `1.2M` (#10).
const tokenCount = (count: number): string => {
  if (count < 1000) {
    return String(count);
  }
  if (count < 1_000_000) {
    return `${(count / 1000).toFixed(count < 10_000 ? 1 : 0)}k`;
  }
  return `${(count / 1_000_000).toFixed(1)}M`;
};

const sayingOf = ({ tokensAfter, tokensBefore }: Compaction): string =>
  tokensBefore === null || tokensAfter === null
    ? text("session.compacted")
    : text("session.compactedTokens", {
        before: tokenCount(tokensBefore),
        after: tokenCount(tokensAfter),
      });

/**
 * The line across the conversation where the Harness compacted it, as Variant A draws it: what
 * it held before and after, where the Harness says.
 */
export const CompactionLine = ({ compaction }: { readonly compaction: Compaction }) => (
  <div
    data-compaction={compaction.by}
    className="my-3 flex items-center gap-3 text-[13px] text-muted-foreground"
  >
    <span aria-hidden className="h-px flex-1 bg-border" />
    <p className="text-center text-balance">{sayingOf(compaction)}</p>
    <span aria-hidden className="h-px flex-1 bg-border" />
  </div>
);
