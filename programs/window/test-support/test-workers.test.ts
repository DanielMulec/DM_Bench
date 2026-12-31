import { describe, expect, it } from "vite-plus/test";

import { testWorkers } from "./test-workers.ts";

describe("how many workers run the tests at once", () => {
  it("is two, or the number asked for", () => {
    expect(testWorkers({})).toEqual({ maxWorkers: 2 });
    expect(testWorkers({ DM_BENCH_MAX_WORKERS: "4" })).toEqual({ maxWorkers: 4 });
  });

  it.each(["", "0", "-1", "1.5", "many", "Infinity"])("is two where %j is asked for", (asked) => {
    expect(testWorkers({ DM_BENCH_MAX_WORKERS: asked })).toEqual({ maxWorkers: 2 });
  });

  it("is left to Vitest in CI", () => {
    expect(testWorkers({ CI: "true", DM_BENCH_MAX_WORKERS: "4" })).toEqual({});
  });
});
