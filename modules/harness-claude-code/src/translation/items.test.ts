import { assert, describe, it } from "@effect/vitest";

import { blockItemId, requestItemId, toolItemId } from "./items.ts";

describe("the ids of the Session Items of Claude Code's reports", () => {
  it("stay the ids Session Items were saved under", () => {
    assert.strictEqual(blockItemId("conv-1", "msg-1", 0), "1f1137a4ec50696c8a66e735169900b5");
    assert.strictEqual(toolItemId("conv-1", "toolu_1"), "9b3c906ccad3f90b0f19ed6519b63e2f");
    assert.strictEqual(requestItemId("conv-1", "toolu_1"), "f5756880bfb4a7636c34f4f469a3f825");
  });
});
