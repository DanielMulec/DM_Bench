/**
 * The counts of a change's lines as they are drawn, in real Chromium: a side with no lines is
 * left out, unless neither side has any.
 */
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vite-plus/test";

import { LineCounts } from "./diff.tsx";

const countsShown = (added: number, removed: number): string | undefined => {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  flushSync(() => root.render(<LineCounts added={added} removed={removed} />));
  const shown = container.textContent;
  root.unmount();
  container.remove();
  return shown;
};

describe("the counts of a change's lines", () => {
  it("shows only the added lines of a new file, only the removed of a deleted one, both of a change that has both, and +0 for one with neither", () => {
    expect([countsShown(2, 0), countsShown(0, 3), countsShown(2, 1), countsShown(0, 0)]).toEqual([
      "+2",
      "−3",
      "+2−1",
      "+0",
    ]);
  });
});
